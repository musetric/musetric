import { type api } from '@musetric/api';
import {
  createSongPieces,
  type EngineState,
  isPlaying,
  leastFarSeconds,
  type SongPiece,
} from '@musetric/engine';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { engine } from '../../../engine/engine.js';
import { waitForTake } from '../calibration/takeActions.js';
import { getLoopTryPlan } from '../loop/loopTryPlan.js';
import { useProjectStore } from '../store.js';
import {
  createVoiceFinder,
  findVoice,
  type MissedVoice,
  type SungSong,
} from './findVoice.js';
import { type HeardPiece } from './heardPiece.js';
import {
  mixPiece,
  placePiece,
  pressSpeaker,
  type VoiceListening,
  type VoiceName,
} from './playPiece.js';
import { type Singing, tellMissed } from './singing.js';
import { getSongWords } from './songWords.js';
import { keepHand, turnHandle, type VoiceHandle } from './voiceHandle.js';
import { watchSinging } from './watchSinging.js';

const wholePieceSeconds = 0.5;

export type VoiceCalibrationState = {
  piece?: SongPiece;
  step: 'open' | 'singing' | 'measuring';
  heard?: HeardPiece;
  missed?: MissedVoice;
  hand?: number;
  finding?: VoiceHandle;
  listening: VoiceListening;
};

const initialState: VoiceCalibrationState = { step: 'open', listening: 'both' };

const dropWaitingTake = () => {
  useProjectStore.getState().setTakeWaiting(false);
};

const readLevel = () => engine.store.get().voiceLevel;

export type VoiceCalibrationSong = SungSong & {
  projectId: number;
  subtitle: readonly api.subtitle.Segment[];
};

export type VoiceCalibration = {
  store: StoreApi<VoiceCalibrationState>;
  open: () => () => void;
  whenBack: () => Promise<void>;
  choose: (seconds: number) => void;
  sing: () => Promise<void>;
  stop: () => void;
  play: () => void;
  listen: (name: VoiceName) => void;
  turn: (gainDb: number) => void;
  keep: () => void;
};

export const createVoiceCalibration = (
  song: VoiceCalibrationSong,
): VoiceCalibration | undefined => {
  const { projectId, subtitle } = song;
  const pieces = createSongPieces(getSongWords(subtitle), song.lead);
  if (!pieces) {
    return undefined;
  }
  const { sampleRate } = engine.opened;
  const store = createStore<VoiceCalibrationState>()(() => initialState);
  let songIsAside = false;
  let back: Promise<void> = Promise.resolve();
  let inputKey: string | undefined = undefined;
  let singing: Singing | undefined = undefined;

  const mix = () => {
    const { listening, heard } = store.getState();
    mixPiece(listening, singing ? undefined : heard);
  };

  const canChange = () =>
    songIsAside &&
    store.getState().step === 'open' &&
    engine.store.get().loopTryPhase === undefined;

  const begin = (piece: SongPiece) => {
    if (isPlaying(engine.store.get())) {
      void engine.player.stop();
    }
    const { heard } = store.getState();
    if (heard) {
      engine.player.deleteTry(heard.tryId);
    }
    ({ inputKey } = readLevel());
    store.setState({ piece, heard: undefined, missed: undefined });
    placePiece(piece);
  };

  const followLevel = () => {
    const { piece, step } = store.getState();
    if (!songIsAside || !piece || step !== 'open') {
      return;
    }
    if (readLevel().inputKey !== inputKey) {
      store.setState({ hand: undefined });
      begin(piece);
      return;
    }
    mix();
  };

  const endSinging = (
    piece: SongPiece,
    ended: Partial<VoiceCalibrationState>,
  ) => {
    singing?.letGo();
    singing = undefined;
    store.setState({ ...ended, step: 'open', finding: undefined });
    const { heard, hand } = store.getState();
    if (readLevel().singerGainDb !== undefined) {
      keepHand(hand);
    }
    placePiece(piece, heard?.toSeconds);
    if (heard) {
      engine.player.selectTry(heard.tryId);
      void engine.player.play();
    }
    followLevel();
  };

  const goBack = (missed?: MissedVoice) => {
    const { piece } = store.getState();
    if (piece && singing) {
      const { listening } = singing;
      endSinging(piece, { missed: tellMissed(singing, missed), listening });
    }
  };

  const findSungTry = (state: EngineState) => {
    const last = state.loopTries.at(-1);
    return last?.id === store.getState().heard?.tryId ? undefined : last;
  };

  const stopSinging = async () => {
    const ended = singing;
    if (!songIsAside || !ended) {
      return;
    }
    store.setState({ step: 'measuring' });
    await engine.player.stop();
    if (singing === ended && !findSungTry(engine.store.get())) {
      goBack();
    }
  };

  const followVoice = (state: EngineState) => {
    const { loopTryLoudness, voiceLevel } = state;
    const { step, finding } = store.getState();
    if (!singing || !loopTryLoudness || !finding || step !== 'singing') {
      return;
    }
    const found = singing.find(loopTryLoudness, voiceLevel.gainDb, finding);
    if (found === 'nobody') {
      singing.ending = 'silent';
      void stopSinging();
    } else {
      store.setState({ finding: found });
    }
  };

  const hear = (state: EngineState) => {
    const { heardTake, voiceLevel } = state;
    const { piece, heard: before } = store.getState();
    const sungTry = findSungTry(state);
    if (!piece || !singing || !sungTry || heardTake?.takeId !== sungTry.id) {
      return;
    }
    const miss = (missed?: MissedVoice) => {
      engine.player.deleteTry(sungTry.id);
      goBack(missed);
    };
    if (
      voiceLevel.inputKey !== singing.inputKey ||
      singing.ending === 'silent'
    ) {
      miss();
      return;
    }
    const { runs } = heardTake;
    const found = findVoice(song, runs, voiceLevel.gainDb);
    if ('missed' in found) {
      miss(found.missed);
      return;
    }
    if (before) {
      engine.player.deleteTry(before.tryId);
    }
    engine.voiceLevel.keepHeard({ heardDb: found.offsetDb, asideDb: 0 });
    const sungTo = (sungTry.startFrame + sungTry.frameCount) / sampleRate;
    const { toSeconds } = piece;
    endSinging(piece, {
      missed: undefined,
      listening: 'both',
      heard: {
        tryId: sungTry.id,
        runs,
        gainDb: voiceLevel.gainDb,
        toSeconds: sungTo < toSeconds - wholePieceSeconds ? sungTo : toSeconds,
      },
    });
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
          begin(pieces.startingWithLineAt(seconds));
        }
        return putBack;
      });
      const unwatch = watchSinging({
        pieceEnded: () => {
          if (singing) {
            store.setState({ step: 'measuring' });
          }
        },
        tryEnded: () => {
          void stopSinging();
        },
        voiceCame: followVoice,
        takeHeard: hear,
        levelChanged: followLevel,
      });
      return () => {
        closed = true;
        songIsAside = false;
        singing?.letGo();
        singing = undefined;
        dropWaitingTake();
        unwatch();
        void opened
          .then(async (putBack) => putBack())
          .catch((error: unknown) => {
            console.error('The song did not come back as it was', error);
          })
          .finally(resolve);
      };
    },
    whenBack: async () => back,
    choose: (seconds) => {
      const piece = pieces.startingWithLineAt(seconds);
      if (canChange() && piece.first !== store.getState().piece?.first) {
        begin(piece);
      }
    },
    sing: async () => {
      if (!canChange() || !(await waitForTake()) || !canChange()) {
        return;
      }
      const { piece, listening } = store.getState();
      if (!piece) {
        return;
      }
      placePiece(piece);
      const plan = getLoopTryPlan({
        ...engine.store.get(),
        subtitle,
        sampleRate,
      });
      if (!plan) {
        return;
      }
      const { gainDb, singerGainDb, ...level } = readLevel();
      const run: Singing = {
        inputKey: level.inputKey,
        listening,
        find: createVoiceFinder(song),
        letGo: engine.voiceLevel.holdUnlimited(),
      };
      singing = run;
      store.setState({
        step: 'singing',
        missed: undefined,
        finding: { gainDb, markDb: singerGainDb },
        listening: 'both',
      });
      mix();
      try {
        await engine.player.recordTry(projectId, {
          ...plan,
          sungFrame: Math.min(
            plan.sungFrame,
            Math.round((piece.fromSeconds + leastFarSeconds) * sampleRate),
          ),
        });
      } catch (error) {
        console.error('The piece was not recorded', error);
      }
      if (singing === run && !engine.store.get().loopTryPhase) {
        void stopSinging();
      }
    },
    stop: () => {
      if (singing && store.getState().step === 'singing') {
        singing.ending = 'stopped';
        void stopSinging();
      }
    },
    play: () => {
      if (!canChange()) {
        return;
      }
      if (isPlaying(engine.store.get())) {
        void engine.player.stop();
        return;
      }
      store.setState({ missed: undefined });
      mix();
      void engine.player.play();
    },
    listen: (name) => {
      if (!songIsAside) {
        return;
      }
      const listening = pressSpeaker(store.getState().listening, name);
      store.setState({ listening });
      mix();
    },
    turn: (gainDb) => {
      const hand = turnHandle(gainDb, store.getState().finding);
      store.setState({ hand, missed: undefined });
    },
    keep: () => {
      keepHand(store.getState().hand);
    },
  };
};
