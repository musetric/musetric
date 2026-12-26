import { type api } from '@musetric/api';
import {
  createSongPieces,
  type Engine,
  type EngineState,
  gainOfDb,
  hearLeadUnder,
  isOverloaded,
  judgeTakeLoudness,
  type SongPiece,
  type VoiceLevelState,
} from '@musetric/engine';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { engine } from '../../../engine/engine.js';
import { waitForTake } from '../calibration/takeActions.js';
import { getLoopTryPlan } from '../loop/loopTryPlan.js';
import { useProjectStore } from '../store.js';
import { type HeardPiece, type SungPiece } from './heardPiece.js';
import { mixPiece, type VoiceListening } from './mixPiece.js';
import { getSongWords } from './songWords.js';

type MissedStep = 'short' | 'silent' | 'broken';

export type VoiceCalibrationStep =
  'ask' | 'singing' | 'measuring' | 'done' | MissedStep;

export type VoiceCalibrationState = {
  piece?: SongPiece;
  picked?: SongPiece;
  step: VoiceCalibrationStep;
  sung?: SungPiece;
  heard?: HeardPiece;
  loweredDb: number;
  listening: VoiceListening;
  byHand: boolean;
};

const initialState: VoiceCalibrationState = {
  step: 'ask',
  loweredDb: 0,
  listening: 'both',
  byHand: false,
};

const dropWaitingTake = () => {
  useProjectStore.getState().setTakeWaiting(false);
};

const isSinging = (step: VoiceCalibrationStep): boolean =>
  step === 'singing' || step === 'measuring';

const getLastTry = (state: EngineState) => state.loopTries.at(-1);

export type VoiceCalibrationSong = {
  projectId: number;
  subtitle: readonly api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
};

export type VoiceCalibration = {
  store: StoreApi<VoiceCalibrationState>;
  open: () => () => void;
  whenBack: () => Promise<void>;
  pick: (seconds?: number) => void;
  leavePicking: () => void;
  takePicked: () => void;
  sing: () => Promise<void>;
  stop: () => void;
  listen: (listening: VoiceListening | undefined) => void;
  setByHand: () => void;
  singInstead: () => void;
  matchSinger: () => void;
  keep: () => void;
};

export const createVoiceCalibration = (
  song: VoiceCalibrationSong,
): VoiceCalibration | undefined => {
  const { projectId, subtitle, lead, songGainDb } = song;
  const pieces = createSongPieces(getSongWords(subtitle), lead);
  if (!pieces) {
    return undefined;
  }
  const { sampleRate } = engine.opened;
  const store = createStore<VoiceCalibrationState>()(() => initialState);
  let songIsAside = false;
  let back: Promise<void> = Promise.resolve();
  let sungLevel: VoiceLevelState | undefined = undefined;
  let singingInputKey: string | undefined = undefined;
  let trial: ReturnType<Engine['voiceLevel']['tryHeard']> | undefined =
    undefined;
  let release: (() => void) | undefined = undefined;

  const letGo = () => {
    release?.();
    release = undefined;
  };

  const dropTry = () => {
    const loopTry = getLastTry(engine.store.get());
    if (loopTry) {
      engine.player.deleteTry(loopTry.id);
    }
  };

  const goToStart = () => {
    const { piece } = store.getState();
    if (piece && songIsAside) {
      engine.player.seek(Math.round(piece.fromSeconds * sampleRate), 'player');
    }
  };

  const canChange = () =>
    songIsAside &&
    !isSinging(store.getState().step) &&
    engine.store.get().loopTryPhase === undefined;

  const choose = (piece: SongPiece | undefined) => {
    if (!piece || !canChange()) {
      return;
    }
    if (store.getState().step !== 'ask') {
      void engine.player.stop();
    }
    dropTry();
    store.setState({
      piece,
      picked: undefined,
      step: 'ask',
      sung: undefined,
      heard: undefined,
    });
    const range = {
      fromFrame: Math.round(piece.fromSeconds * sampleRate),
      toFrame: Math.round(piece.toSeconds * sampleRate),
    };
    engine.player.setRange(range);
    goToStart();
  };

  const mix = (listening: VoiceListening) => {
    const { heard } = store.getState();
    mixPiece(listening, gainOfDb(heard?.addedDb ?? 0));
  };

  const endSinging = () => {
    if (!songIsAside || !isSinging(store.getState().step)) {
      return;
    }
    void engine.player.stop();
    const loopTry = getLastTry(engine.store.get());
    store.setState({ step: loopTry ? 'measuring' : 'ask' });
  };

  const watchPieceEnd = () => {
    let sungTo = 0;
    return engine.position.subscribe((frameIndex) => {
      const turned = frameIndex < sungTo - sampleRate / 2;
      sungTo = frameIndex;
      if (
        turned &&
        store.getState().step === 'singing' &&
        engine.store.get().loopTryPhase === 'writing'
      ) {
        store.setState({ step: 'measuring' });
      }
    });
  };

  const followNumber = () => {
    const { heard, listening, piece } = store.getState();
    const { inputKey, gainDb } = engine.store.get().voiceLevel;
    if (!songIsAside || !heard || !sungLevel) {
      return;
    }
    if (sungLevel.inputKey !== inputKey) {
      choose(piece);
      return;
    }
    store.setState({
      heard: { ...heard, addedDb: gainDb - sungLevel.gainDb },
    });
    mix(listening);
  };

  const hear = (state: EngineState) => {
    const { heardTake, voiceLevel } = state;
    const { step, piece, byHand } = store.getState();
    if (
      !piece ||
      !isSinging(step) ||
      !heardTake ||
      heardTake.takeId !== getLastTry(state)?.id
    ) {
      return;
    }
    goToStart();
    letGo();
    if (voiceLevel.inputKey !== singingInputKey) {
      dropTry();
      store.setState({ step: 'ask' });
      return;
    }
    const { runs } = heardTake;
    const sung = { runs, gainDb: voiceLevel.gainDb };
    const { offset, heldSeconds } = judgeTakeLoudness(
      hearLeadUnder(runs, lead, songGainDb),
    );
    const miss = (missed: MissedStep) => {
      dropTry();
      store.setState({ step: missed, sung });
    };
    if (isOverloaded(runs, sung.gainDb)) {
      miss('broken');
      return;
    }
    if (!offset) {
      miss(heldSeconds > 0 ? 'short' : 'silent');
      return;
    }
    const { offsetDb } = offset;
    const before = engine.store.get().voiceLevel.gainDb;
    const heardDb = offsetDb + before - sung.gainDb;
    if (byHand) {
      trial = engine.voiceLevel.tryHeard(heardDb);
    } else {
      engine.voiceLevel.keepHeard({ heardDb, asideDb: 0 });
    }
    sungLevel = voiceLevel;
    const { gainDb } = engine.store.get().voiceLevel;
    const addedDb = gainDb - sung.gainDb;
    store.setState({
      step: 'done',
      sung,
      heard: { offsetDb, addedDb, raisedDb: gainDb - before },
      listening: 'both',
    });
    mix('both');
    void engine.player.play();
  };

  return {
    store,
    open: () => {
      let closed = false;
      const { promise, resolve } = Promise.withResolvers<void>();
      back = promise;
      store.setState(initialState, true);
      dropWaitingTake();
      const opened = engine.player.setAside().then((putBack) => {
        if (!closed) {
          songIsAside = true;
          const seconds = engine.position.read() / sampleRate;
          choose(pieces.startingWithLineAt(seconds));
        }
        return putBack;
      });
      const unsubscribes = [
        watchPieceEnd(),
        engine.store.subscribe(
          (state) => state.loopTryPhase,
          (phase) => {
            if (phase === undefined) {
              endSinging();
            }
          },
        ),
        engine.store.subscribe(
          (state) => state.heardTake,
          () => {
            hear(engine.store.get());
          },
        ),
        engine.store.subscribe((state) => state.voiceLevel, followNumber),
        store.subscribe((state) => {
          if (!isSinging(state.step)) {
            letGo();
          }
        }),
      ];
      return () => {
        closed = true;
        songIsAside = false;
        letGo();
        trial?.end();
        dropWaitingTake();
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
        void opened
          .then(async (putBack) => putBack())
          .catch((error: unknown) => {
            console.error('The song did not come back as it was', error);
          })
          .finally(resolve);
      };
    },
    whenBack: async () => back,
    pick: (seconds) => {
      if (canChange()) {
        store.setState((state) => ({
          step: 'ask',
          sung: undefined,
          picked:
            seconds === undefined
              ? state.piece
              : pieces.startingWithLineAt(seconds),
        }));
      }
    },
    leavePicking: () => {
      store.setState({ picked: undefined });
    },
    takePicked: () => {
      choose(store.getState().picked);
    },
    sing: async () => {
      if (!canChange() || !(await waitForTake()) || !canChange()) {
        return;
      }
      const plan = getLoopTryPlan({
        ...engine.store.get(),
        subtitle,
        sampleRate,
      });
      if (!plan) {
        return;
      }
      dropTry();
      const { inputKey, gainDb } = engine.store.get().voiceLevel;
      singingInputKey = inputKey;
      release = engine.voiceLevel.holdUnlimited();
      store.setState({
        step: 'singing',
        sung: undefined,
        heard: undefined,
        loweredDb: gainDb - engine.store.get().voiceLevel.gainDb,
      });
      mixPiece('both', 1);
      try {
        await engine.player.recordTry(projectId, plan);
      } catch (error) {
        console.error('The piece was not recorded', error);
      }
      const { loopTryPhase } = engine.store.get();
      if (loopTryPhase === undefined) {
        endSinging();
      }
    },
    stop: () => {
      store.setState({ step: 'ask' });
      void engine.player.stop().then(goToStart);
    },
    listen: (listening) => {
      if (!songIsAside) {
        return;
      }
      if (!listening) {
        void engine.player.stop();
        return;
      }
      mix(listening);
      store.setState({ listening });
      void engine.player.play();
    },
    setByHand: () => {
      store.setState(
        store.getState().step === 'done'
          ? { byHand: true }
          : { byHand: true, step: 'ask', sung: undefined },
      );
    },
    singInstead: () => {
      store.setState({ byHand: false });
    },
    matchSinger: () => {
      const { gainDb: before, singerGainDb } = engine.store.get().voiceLevel;
      if (singerGainDb === undefined) {
        return;
      }
      engine.voiceLevel.setGain(singerGainDb);
      const raisedDb = engine.store.get().voiceLevel.gainDb - before;
      const { heard } = store.getState();
      store.setState({ byHand: false, heard: heard && { ...heard, raisedDb } });
    },
    keep: () => {
      trial?.keep();
    },
  };
};
