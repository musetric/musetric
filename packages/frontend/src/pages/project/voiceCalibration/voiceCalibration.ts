import {
  createSongPieces,
  type EngineState,
  isPlaying,
  type SongPiece,
} from '@musetric/engine';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { engine } from '../../../engine/engine.js';
import { waitForTake } from '../calibration/takeActions.js';
import { useProjectStore } from '../store.js';
import {
  createVoiceFinder,
  findVoice,
  type SungSong,
  type UnheardVoice,
} from './findVoice.js';
import {
  mixPiece,
  placePiece,
  pressSpeaker,
  type VoiceName,
} from './playPiece.js';
import { type RecordedSong, recordPiece } from './recordPiece.js';
import { logSinging, type Singing } from './singing.js';
import { getSongWords } from './songWords.js';
import {
  initialState,
  type VoiceCalibrationState,
} from './voiceCalibrationState.js';
import { keepHand, turnHandle } from './voiceHandle.js';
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
    store.setState({ piece, missed: undefined });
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
    singing?.onRoute.end();
    singing = undefined;
    store.setState({
      ...ended,
      step: 'open',
      finding: undefined,
      doubt: undefined,
    });
    const { heard, hand } = store.getState();
    const level = readLevel();
    if (level.inputKey === inputKey && level.singerGainDb !== undefined) {
      keepHand(hand);
    }
    placePiece(piece, heard?.toSeconds);
    if (heard) {
      engine.player.selectTry(heard.tryId);
      void engine.player.play();
    }
    followLevel();
  };

  const goBack = (missed?: UnheardVoice) => {
    const { piece, hand } = store.getState();
    if (!piece || !singing) {
      return;
    }
    const { listening, ending } = singing;
    if (ending === 'left') {
      dropHeard();
      endSinging(piece, { listening, hand: undefined });
      return;
    }
    endSinging(piece, {
      missed: ending === 'stopped' ? undefined : missed,
      listening,
      hand: hand ?? singing.hand,
    });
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
    const sungTry = findSungTry(engine.store.get());
    const left = ended.ending === 'left';
    if (singing !== ended || (sungTry && !left)) {
      return;
    }
    if (sungTry) {
      engine.player.deleteTry(sungTry.id);
    }
    logSinging(ended, undefined, readLevel().gainDb);
    goBack();
  };

  const leaveRoute = () => {
    if (singing) {
      singing.ending = 'left';
      void stopSinging();
    }
  };

  const followVoice = (state: EngineState) => {
    const { loopTryLoudness, voiceLevel } = state;
    const { step, finding } = store.getState();
    if (!singing?.find || !loopTryLoudness || !finding || step !== 'singing') {
      return;
    }
    const { gainDb } = voiceLevel;
    const { doubt, ...found } = singing.find(loopTryLoudness, gainDb, finding);
    store.setState({ ...found, doubt });
  };

  const hear = async (heardTake: EngineState['heardTake']) => {
    const run = singing;
    if (!run || !heardTake || (await run.onRoute.askStopped())) {
      return;
    }
    const { piece } = store.getState();
    const state = engine.store.get();
    const sungTry = findSungTry(state);
    if (!piece || singing !== run || heardTake.takeId !== sungTry?.id) {
      return;
    }
    const { runs } = heardTake;
    const { gainDb } = state.voiceLevel;
    const { onSpeaker } = run;
    const found = findVoice(song, runs, { gainDb, onSpeaker });
    logSinging(run, found, gainDb);
    if ('missed' in found) {
      engine.player.deleteTry(sungTry.id);
      goBack(found.missed);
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
        gainDb,
        advice: found.advice,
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
            singing.ending ??= 'whole';
            store.setState({ step: 'measuring' });
          }
        },
        tryEnded: () => {
          void stopSinging();
        },
        voiceCame: followVoice,
        takeHeard: (state) => {
          void hear(state.heardTake);
        },
        levelChanged: followLevel,
      });
      return () => {
        closed = true;
        songIsAside = false;
        if (singing) {
          singing.ending = 'closed';
          logSinging(singing, undefined, readLevel().gainDb);
          singing.letGo();
          singing.onRoute.end();
          singing = undefined;
        }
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
      const { piece, listening, hand } = store.getState();
      if (!piece) {
        return;
      }
      placePiece(piece);
      const { songReachesMicrophone, gainDb, singerGainDb } = readLevel();
      const presetDb = hand ?? gainDb;
      const run: Singing = {
        onRoute: engine.route.begin('volume', { stop: leaveRoute }),
        onSpeaker: songReachesMicrophone,
        presetDb,
        hand,
        listening,
        find: songReachesMicrophone ? undefined : createVoiceFinder(song),
        letGo: engine.voiceLevel.holdUnlimited(),
      };
      singing = run;
      store.setState({
        step: 'singing',
        missed: undefined,
        hand: undefined,
        finding: { gainDb: presetDb, markDb: singerGainDb },
        listening: 'both',
      });
      mix();
      await recordPiece(song, piece, songReachesMicrophone);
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
