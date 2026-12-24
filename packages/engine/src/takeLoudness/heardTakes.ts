import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isPlaying, isRecording, type VoiceLevelState } from '../state.js';
import { type HeardRun, type HeardTake } from './protocol.cross.js';

type EndedTake = {
  takeId: string;
  microphone?: VoiceLevelState;
};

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
  let endedTake: EndedTake | undefined = undefined;
  let firstMicrophone: VoiceLevelState | undefined = undefined;

  const forget = () => {
    endedTake = undefined;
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

  store.subscribe(isRecording, (recording) => {
    if (recording) {
      firstMicrophone = store.get().voiceLevel;
    }
  });

  return {
    expect: (takeId) => {
      const { voiceLevel } = store.get();
      const microphone =
        voiceLevel === firstMicrophone ? voiceLevel : undefined;
      endedTake = voiceLevel.songReachesMicrophone
        ? undefined
        : { takeId, microphone };
    },
    hear: (heard) => {
      if (endedTake && heard.takeId === endedTake.takeId) {
        const { microphone } = endedTake;
        store.update((state) => {
          state.heardTake = { ...heard, microphone };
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
      if (takeId === endedTake?.takeId) {
        forget();
      }
    },
    forget,
  };
};
