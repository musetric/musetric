import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { isRecording, type VoiceLevelState } from '../state.js';
import { type HeardRun, type HeardTake } from './protocol.cross.js';

type EndedTake = {
  takeId: string;
  microphone?: VoiceLevelState;
  songReached: boolean;
};

export type HeardTakes = {
  expect: (takeId: string) => void;
  hear: (heard: HeardTake) => void;
  miss: (message: { takeId: string }) => void;
  hearTry: (message: { heard?: HeardRun }) => void;
  hearSinging: (message: { heard?: HeardRun }) => void;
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
      state.sungLoudness = undefined;
    });
  };

  store.subscribe(isRecording, (recording) => {
    if (recording) {
      forget();
      firstMicrophone = store.get().voiceLevel;
    }
  });

  return {
    expect: (takeId) => {
      const { voiceLevel } = store.get();
      const microphone =
        voiceLevel === firstMicrophone ? voiceLevel : undefined;
      const songReached = voiceLevel.songReachesMicrophone;
      endedTake = { takeId, microphone, songReached };
    },
    hear: (heard) => {
      if (endedTake && heard.takeId === endedTake.takeId) {
        const { microphone, songReached } = endedTake;
        store.update((state) => {
          state.heardTake = { ...heard, microphone, songReached };
          state.sungLoudness = undefined;
          if (!state.songAside && !songReached) {
            state.takeShift = {
              takeId: heard.takeId,
              lateSeconds: heard.lateSeconds,
            };
          }
        });
      }
    },
    miss: (message) => {
      if (message.takeId === endedTake?.takeId) {
        store.update((state) => {
          state.sungLoudness = undefined;
        });
      }
    },
    hearTry: (message) => {
      store.update((state) => {
        state.loopTryLoudness = message.heard;
      });
    },
    hearSinging: (message) => {
      if (isRecording(store.get())) {
        store.update((state) => {
          state.sungLoudness = message.heard;
        });
      }
    },
    drop: (takeId) => {
      if (takeId === endedTake?.takeId) {
        forget();
      }
    },
    forget,
  };
};
