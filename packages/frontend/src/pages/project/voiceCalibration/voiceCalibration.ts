import { type api } from '@musetric/api';
import {
  createSongPieces,
  type Engine,
  type EngineState,
  gainOfDb,
  hearLeadUnder,
  judgeTakeLoudness,
  type SongPiece,
  type SongPieceSide,
  type VoiceLevelState,
} from '@musetric/engine';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { engine } from '../../../engine/engine.js';
import { waitForTake } from '../calibration/takeActions.js';
import { getLoopTryPlan } from '../loop/loopTryPlan.js';
import { loopView } from '../loop/loopView.js';
import { useProjectStore } from '../store.js';
import { type HeardPiece } from './heardPiece.js';
import { mixPiece, type VoiceListening } from './mixPiece.js';
import { getSongWords } from './songWords.js';

export type VoiceCalibrationStep =
  'ask' | 'singing' | 'measuring' | 'done' | 'short' | 'silent';

export type VoiceCalibrationState = {
  piece?: SongPiece;
  step: VoiceCalibrationStep;
  dragged: boolean;
  heard?: HeardPiece;
  listening: VoiceListening;
  byHand: boolean;
};

const initialState: VoiceCalibrationState = {
  step: 'ask',
  dragged: false,
  listening: 'both',
  byHand: false,
};

const dropWaitingTake = () => {
  useProjectStore.getState().setTakeWaiting(false);
};

export const isSinging = (step: VoiceCalibrationStep): boolean =>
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
  goTo: (seconds: number) => void;
  goBeside: (side: SongPieceSide) => void;
  hasBeside: (side: SongPieceSide) => boolean;
  dragStart: (seconds: number) => void;
  dragEnd: (seconds: number) => void;
  dragOver: (fromSeconds: number, toSeconds: number) => void;
  drop: () => void;
  sing: () => Promise<void>;
  stop: () => void;
  again: () => void;
  listen: (listening: VoiceListening) => void;
  toggleByHand: () => void;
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

  const dropTry = () => {
    const loopTry = getLastTry(engine.store.get());
    if (loopTry) {
      engine.player.deleteTry(loopTry.id);
    }
  };

  const stopSong = () => {
    void engine.player.stop();
  };

  const goToStart = (piece: SongPiece) => {
    engine.player.seek(Math.round(piece.fromSeconds * sampleRate), 'player');
  };

  const canChange = () =>
    songIsAside &&
    !isSinging(store.getState().step) &&
    engine.store.get().loopTryPhase === undefined;

  const choose = (piece: SongPiece | undefined, dragged: boolean) => {
    if (!piece || !canChange()) {
      return;
    }
    if (store.getState().step !== 'ask') {
      stopSong();
    }
    dropTry();
    store.setState({ piece, dragged, step: 'ask', heard: undefined });
    const range = {
      fromFrame: Math.round(piece.fromSeconds * sampleRate),
      toFrame: Math.round(piece.toSeconds * sampleRate),
    };
    engine.player.setRange(range);
    if (!dragged) {
      loopView.follow(range);
      goToStart(piece);
    }
  };

  const mix = (listening: VoiceListening) => {
    const { heard } = store.getState();
    mixPiece(listening, gainOfDb(heard?.addedDb ?? 0));
  };

  const endSinging = () => {
    if (!songIsAside || !isSinging(store.getState().step)) {
      return;
    }
    stopSong();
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
      choose(piece, false);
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
    if (voiceLevel.inputKey !== singingInputKey) {
      dropTry();
      store.setState({ step: 'ask' });
      return;
    }
    const { runs } = heardTake;
    const { offset, heldSeconds } = judgeTakeLoudness(
      hearLeadUnder(runs, lead, songGainDb),
    );
    if (!offset) {
      dropTry();
      store.setState({ step: heldSeconds > 0 ? 'short' : 'silent' });
      return;
    }
    const { offsetDb } = offset;
    if (byHand) {
      trial = engine.voiceLevel.tryHeard(offsetDb);
    } else {
      engine.voiceLevel.keepHeard({ heardDb: offsetDb, asideDb: 0 });
    }
    sungLevel = voiceLevel;
    const addedDb = engine.store.get().voiceLevel.gainDb - voiceLevel.gainDb;
    store.setState({
      step: 'done',
      heard: { runs, offsetDb, addedDb },
      listening: 'both',
    });
    mix('both');
    goToStart(piece);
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
          choose(pieces.startingWithLineAt(seconds), false);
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
      ];
      return () => {
        closed = true;
        songIsAside = false;
        trial?.end();
        dropWaitingTake();
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
        void opened
          .then(async (putBack) => putBack())
          .then(() => {
            const { range } = engine.store.get();
            if (range) {
              loopView.follow(range);
            } else {
              loopView.leave();
            }
          })
          .catch((error: unknown) => {
            console.error('The song did not come back as it was', error);
          })
          .finally(resolve);
      };
    },
    whenBack: async () => back,
    goTo: (seconds) => {
      choose(pieces.startingWithLineAt(seconds), false);
    },
    goBeside: (side) => {
      const { piece } = store.getState();
      choose(piece && pieces.beside(piece, side), false);
    },
    hasBeside: (side) => {
      const { piece } = store.getState();
      return piece !== undefined && pieces.beside(piece, side) !== undefined;
    },
    dragStart: (seconds) => {
      const { piece } = store.getState();
      choose(piece && pieces.withStartAt(piece, seconds), true);
    },
    dragEnd: (seconds) => {
      const { piece } = store.getState();
      choose(piece && pieces.withEndAt(piece, seconds), true);
    },
    dragOver: (fromSeconds, toSeconds) => {
      choose(pieces.withEndAt(pieces.startingAt(fromSeconds), toSeconds), true);
    },
    drop: () => {
      choose(store.getState().piece, false);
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
      singingInputKey = engine.store.get().voiceLevel.inputKey;
      store.setState({ step: 'singing', heard: undefined });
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
      stopSong();
    },
    again: () => {
      choose(store.getState().piece, false);
    },
    listen: (listening) => {
      if (!songIsAside) {
        return;
      }
      mix(listening);
      store.setState({ listening });
      void engine.player.play();
    },
    toggleByHand: () => {
      const { step, byHand } = store.getState();
      if (!isSinging(step)) {
        const missed = step === 'short' || step === 'silent';
        store.setState({
          byHand: missed || !byHand,
          step: missed ? 'ask' : step,
        });
      }
    },
    keep: () => {
      trial?.keep();
    },
  };
};
