import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineRange } from '../protocol.cross.js';
import {
  clampToRange,
  type EngineTrackKey,
  isPlaying,
  isRecording,
} from '../state.js';
import { type EnginePlayerMoves } from './moves.js';
import { type EnginePlayback } from './playback.js';
import { type PressPlay } from './pressPlay.js';
import { type EngineSeeks } from './seeks.js';
import { type SoloPass } from './soloPass.js';

export type EnginePlayerSolo = {
  playSolo: (
    range: EngineRange,
    passes: Iterable<readonly EngineTrackKey[]>,
  ) => Promise<void>;
};

export type CreateEnginePlayerSoloOptions = {
  store: Store<EngineStoreState>;
  seeks: EngineSeeks;
  pass: SoloPass;
  seek: EnginePlayerMoves['seek'];
  pressPlay: PressPlay;
  getEnginePlayback: () => EnginePlayback;
};

export const createEnginePlayerSolo = (
  options: CreateEnginePlayerSoloOptions,
): EnginePlayerSolo => {
  const { store, seeks, pass, seek, pressPlay, getEnginePlayback } = options;

  const sendSolo = () => {
    const enginePlayback = getEnginePlayback();
    enginePlayback.sendRange();
    enginePlayback.sendTrackVolumes();
    enginePlayback.sendMetronome();
  };

  const leave = () => {
    store.update((state) => {
      state.solo = undefined;
    });
    sendSolo();
  };

  const interrupt = () => {
    pass.interrupt();
    if (store.get().solo) {
      leave();
    }
  };

  const playPass = async (
    range: EngineRange,
    tracks: readonly EngineTrackKey[],
  ) => {
    const own = pass.begin();
    await pressPlay(async (start) => {
      store.update((state) => {
        state.solo = { range, tracks: [...tracks] };
      });
      seek(range.fromFrame, 'player');
      sendSolo();
      await start();
    });
    if (!isPlaying(store.get())) {
      own.resolve(false);
    }
    return own.promise;
  };

  store.subscribe(isPlaying, (playing) => {
    if (!playing) {
      pass.interrupt();
    }
  });
  store.subscribe(
    (state) => isRecording(state) || state.range !== undefined,
    (taken) => {
      if (taken) {
        interrupt();
      }
    },
  );
  seeks.subscribe((event) => {
    const { solo } = store.get();
    if (
      solo &&
      clampToRange(event.frameIndex, solo.range) !== event.frameIndex
    ) {
      interrupt();
    }
  });

  return {
    playSolo: async (range, passes) => {
      try {
        for (const tracks of passes) {
          if (!(await playPass(range, tracks))) {
            break;
          }
        }
      } finally {
        if (store.get().solo?.range === range) {
          leave();
        }
      }
    },
  };
};
