import {
  createSongPieces,
  type EngineState,
  isPlaying,
  type SongPiece,
} from '@musetric/engine';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { engine } from '../../../engine/engine.js';
import { waitForTake } from '../calibration/takeActions.js';
import { type RunUp } from '../count/runUp.js';
import { useProjectStore } from '../store.js';
import { createVoiceFinder, findVoice, type SungSong } from './findVoice.js';
import { hearOnSpeaker, moveToSilence } from './hearOnSpeaker.js';
import {
  mixPiece,
  placePiece,
  pressSpeaker,
  type VoiceName,
} from './playPiece.js';
import { type RecordedSong, recordPiece } from './recordPiece.js';
import {
  isRouteLeft,
  type MissedSinging,
  type Singing,
  tellMissed,
} from './singing.js';
import { getSongWords } from './songWords.js';
import {
  initialState,
  type VoiceCalibrationState,
} from './voiceCalibrationState.js';
import { keepHand, turnHandle, type VoiceHandle } from './voiceHandle.js';
import { watchSinging } from './watchSinging.js';

const wholePieceSeconds = 0.5;

const dropWaitingTake = () => {
  useProjectStore.getState().setTakeWaiting(false);
};

const readLevel = () => engine.store.get().voiceLevel;

export type VoiceCalibrationSong = SungSong & RecordedSong;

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
  const pieces = createSongPieces(getSongWords(song.subtitle), song.lead);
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

  const dropHeard = () => {
    const { heard } = store.getState();
    if (heard) {
      engine.player.deleteTry(heard.tryId);
    }
    store.setState({ heard: undefined });
  };

  const begin = (piece: SongPiece) => {
    if (isPlaying(engine.store.get())) {
      void engine.player.stop();
    }
    dropHeard();
    ({ inputKey } = readLevel());
    store.setState({ piece, missed: undefined, room: undefined });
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
    store.setState({
      ...ended,
      step: 'open',
      silence: undefined,
      finding: undefined,
    });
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

  const goBack = (missed?: MissedSinging) => {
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
    if (store.getState().silence) {
      ended.letGo();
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
    if (!singing?.find || !loopTryLoudness || !finding || step !== 'singing') {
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
    const { piece } = store.getState();
    const sungTry = findSungTry(state);
    if (!piece || !singing || !sungTry || heardTake?.takeId !== sungTry.id) {
      return;
    }
    const miss = (missed?: MissedSinging) => {
      engine.player.deleteTry(sungTry.id);
      goBack(missed);
    };
    if (isRouteLeft(singing, voiceLevel) || singing.ending === 'silent') {
      miss();
      return;
    }
    const { runs } = heardTake;
    const found = findVoice(song, runs, voiceLevel.gainDb);
    if ('missed' in found) {
      miss(found.missed);
      return;
    }
    dropHeard();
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

  const beginSinging = (run: Singing, handle: VoiceHandle, silence?: RunUp) => {
    singing = run;
    store.setState({
      step: 'singing',
      silence,
      missed: undefined,
      finding: handle,
      listening: 'both',
    });
    mix();
  };

  const singOnSpeaker = async (piece: SongPiece, handle: VoiceHandle) => {
    const stopping = new AbortController();
    const run: Singing = {
      route: readLevel(),
      listening: store.getState().listening,
      letGo: () => {
        stopping.abort();
      },
    };
    beginSinging(run, handle, moveToSilence(piece));
    const isWanted = () => singing === run;
    const found = await hearOnSpeaker({
      lead: song.lead,
      piece,
      stopping,
      isWanted,
      onSung: () => {
        if (isWanted()) {
          store.setState({ step: 'measuring' });
        }
      },
    });
    if (!isWanted()) {
      return;
    }
    if ('room' in found) {
      dropHeard();
      endSinging(piece, found);
    } else {
      goBack(found.missed);
    }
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
        levelChanged: () => {
          const { step } = store.getState();
          if (
            step === 'singing' &&
            singing &&
            isRouteLeft(singing, readLevel())
          ) {
            void stopSinging();
          } else {
            followLevel();
          }
        },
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
      const level = readLevel();
      const handle = { gainDb: level.gainDb, markDb: level.singerGainDb };
      if (level.songReachesMicrophone) {
        await singOnSpeaker(piece, handle);
        return;
      }
      const run: Singing = {
        route: level,
        listening,
        find: createVoiceFinder(song),
        letGo: engine.voiceLevel.holdUnlimited(),
      };
      beginSinging(run, handle);
      await recordPiece(song, piece);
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
