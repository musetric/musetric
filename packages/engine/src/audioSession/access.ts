import { type Store } from '../common/store.js';
import { type EngineState, type MicrophoneAccess } from '../state.js';
import { type EngineAudioSession } from './engineAudioSession.js';

const isSameAccess = (one: MicrophoneAccess, other: MicrophoneAccess) =>
  one.status === 'blocked'
    ? other.status === 'blocked' && one.blocker === other.blocker
    : one.status === other.status;

export const settleMicrophoneAccess = (
  store: Store<EngineState>,
  access: MicrophoneAccess,
) => {
  const state = store.get();
  const boxStays =
    access.status === 'blocked' || !state.microphoneAccessBoxOpen;
  if (isSameAccess(state.microphoneAccess, access) && boxStays) {
    return;
  }
  store.update((draft) => {
    draft.microphoneAccess = access;
    if (access.status !== 'blocked') {
      draft.microphoneAccessBoxOpen = false;
    }
  });
};

export const refuseMicrophone = (
  store: Store<EngineState>,
  audioSession: EngineAudioSession,
  error: unknown,
): boolean => {
  const blocker = audioSession.readMicrophoneRefusal(error);
  if (!blocker) {
    return false;
  }
  settleMicrophoneAccess(store, { status: 'blocked', blocker });
  return true;
};

export type EngineMicrophoneAccess = {
  boot: () => Promise<void>;
  use: () => Promise<boolean>;
  closeBox: () => void;
  canOpenSettings: () => boolean;
  openSettings: () => void;
};

export type CreateEngineMicrophoneAccessOptions = {
  store: Store<EngineState>;
  audioSession: EngineAudioSession;
};

export const createEngineMicrophoneAccess = (
  options: CreateEngineMicrophoneAccessOptions,
): EngineMicrophoneAccess => {
  const { store, audioSession } = options;
  let asking: Promise<MicrophoneAccess | undefined> | undefined = undefined;

  const read = async () => {
    const access = await audioSession
      .readMicrophoneAccess()
      .catch((error: unknown) => {
        console.error('Failed to read the access to the microphone', error);
        return undefined;
      });
    if (access) {
      settleMicrophoneAccess(store, access);
    }
  };

  const ask = async () => {
    asking ??= audioSession
      .askMicrophoneAccess({ deviceId: store.get().microphoneDeviceId })
      .catch((error: unknown) => {
        console.error('Failed to ask for the microphone', error);
        return undefined;
      })
      .finally(() => {
        asking = undefined;
      });
    const access = await asking;
    if (access) {
      settleMicrophoneAccess(store, access);
    }
    return access;
  };

  const readOnReturn = () => {
    if (document.visibilityState === 'visible') {
      void read();
    }
  };

  const blockerOf = () => {
    const access = store.get().microphoneAccess;
    return access.status === 'blocked' ? access.blocker : undefined;
  };

  return {
    boot: async () => {
      window.addEventListener('focus', readOnReturn);
      document.addEventListener('visibilitychange', readOnReturn);
      audioSession.subscribeMicrophoneAccess(() => {
        void read();
      });
      store.subscribe(
        (state) => state.takeRefusal,
        (refusal) => {
          if (refusal === 'microphone') {
            void read();
          }
        },
      );
      await read();
    },
    use: async () => {
      const access = store.get().microphoneAccess;
      if (access.status === 'allowed') {
        return true;
      }
      if (access.status === 'blocked') {
        store.update((draft) => {
          draft.microphoneAccessBoxOpen = true;
        });
        return false;
      }
      const answer = await ask();
      return answer?.status !== 'blocked';
    },
    closeBox: () => {
      store.update((draft) => {
        draft.microphoneAccessBoxOpen = false;
      });
    },
    canOpenSettings: () => {
      const blocker = blockerOf();
      return (
        blocker !== undefined && audioSession.canOpenMicrophoneSettings(blocker)
      );
    },
    openSettings: () => {
      const blocker = blockerOf();
      if (blocker !== undefined) {
        audioSession.openMicrophoneSettings(blocker);
      }
    },
  };
};
