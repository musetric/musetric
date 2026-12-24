import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isPlaying, isRecording } from '../state.js';
import { type HeardRun, type HeardTake } from './protocol.cross.js';

export type HeardTakes = {
  expect: (takeId: string) => void;
  hear: (heard: HeardTake) => void;
  hearTry: (message: { heard?: HeardRun }) => void;
  drop: (takeId: string) => void;
  forget: () => void;
};

export const createHeardTakes = (
  store: Store<EngineStoreState>,
): HeardTakes => {
  let endedTakeId: string | undefined = undefined;

  const forget = () => {
    endedTakeId = undefined;
    store.update((state) => {
      state.heardTake = undefined;
    });
  };

  store.subscribe(
    (state) => isPlaying(state) || isRecording(state),
    (started) => {
      if (started) {
        forget();
      }
    },
  );

  return {
    expect: (takeId) => {
      endedTakeId = store.get().voiceLevel.songReachesMicrophone
        ? undefined
        : takeId;
    },
    hear: (heard) => {
      if (heard.takeId === endedTakeId) {
        store.update((state) => {
          state.heardTake = heard;
          if (!state.songAside) {
            state.takeShift = {
              takeId: heard.takeId,
              lateSeconds: heard.lateSeconds,
            };
          }
        });
      }
    },
    hearTry: (message) => {
      store.update((state) => {
        state.loopTryLoudness = message.heard;
      });
    },
    drop: (takeId) => {
      if (takeId === endedTakeId) {
        forget();
      }
    },
    forget,
  };
};
