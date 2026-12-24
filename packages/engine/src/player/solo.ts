import {
  type ControlledPromise,
  createControlledPromise,
} from '@musetric/utils';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineRange } from '../protocol.cross.js';
import {
  clampToRange,
  type EngineTrackKey,
  isPlaying,
  isRecording,
} from '../state.js';
import { type PressPlay } from './pressPlay.js';
import { type EngineSeeks } from './seeks.js';

export type EnginePlayerSolo = {
  playSolo: (
    range: EngineRange,
    tracks: readonly EngineTrackKey[],
  ) => Promise<void>;
};

export type CreateEnginePlayerSoloOptions = {
  store: Store<EngineStoreState>;
  seeks: EngineSeeks;
  seek: (frameIndex: number) => void;
  pressPlay: PressPlay;
  sendSolo: () => void;
};

type OwnPlayerSolo = {
  solo: EnginePlayerSolo;
  endPass: () => void;
};

export const createEnginePlayerSolo = (
  options: CreateEnginePlayerSoloOptions,
): OwnPlayerSolo => {
  const { store, seeks, seek, pressPlay, sendSolo } = options;
  let pass: ControlledPromise<boolean> | undefined = undefined;

  const leave = () => {
    store.update((state) => {
      state.solo = undefined;
    });
    sendSolo();
  };

  const interrupt = () => {
    pass?.resolve(false);
    if (store.get().solo) {
      leave();
    }
  };

  const playPass = async (range: EngineRange, track: EngineTrackKey) => {
    pass?.resolve(false);
    const own = createControlledPromise<boolean>();
    pass = own;
    await pressPlay(async (start) => {
      store.update((state) => {
        state.solo = { range, track };
      });
      seek(range.fromFrame);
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
      pass?.resolve(false);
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
  seeks.subscribe(({ frameIndex }) => {
    const { solo } = store.get();
    if (solo && clampToRange(frameIndex, solo.range) !== frameIndex) {
      interrupt();
    }
  });

  return {
    endPass: () => {
      pass?.resolve(true);
    },
    solo: {
      playSolo: async (range, tracks) => {
        try {
          for (const track of tracks) {
            if (!(await playPass(range, track))) {
              break;
            }
          }
        } finally {
          if (store.get().solo?.range === range) {
            leave();
          }
        }
      },
    },
  };
};
