import { type Store } from '../common/store.js';
import { openKnownMicrophone } from '../player/microphone.js';
import { type EngineState } from '../state.js';
import { type EngineAudioSession } from './engineAudioSession.js';

export const reportMicrophoneFailure = (
  store: Store<EngineState>,
  audioSession: EngineAudioSession,
  error: unknown,
): boolean => {
  const denial = audioSession.readMicrophoneDenial(error);
  if (!denial) {
    return false;
  }
  store.update((state) => {
    state.microphoneDenial = denial;
    state.microphoneDenialOpen = true;
  });
  return true;
};

export const clearMicrophoneDenial = (store: Store<EngineState>) => {
  const state = store.get();
  if (state.microphoneDenial === undefined && !state.microphoneDenialOpen) {
    return;
  }
  store.update((draft) => {
    draft.microphoneDenial = undefined;
    draft.microphoneDenialOpen = false;
  });
};

const whenDenialAnswered = async (store: Store<EngineState>) =>
  new Promise<boolean>((resolve) => {
    const answer = () => {
      const { microphoneDenial, microphoneDenialOpen } = store.get();
      if (microphoneDenialOpen) {
        return false;
      }
      resolve(microphoneDenial === undefined);
      return true;
    };
    if (answer()) {
      return;
    }
    const unsubscribe = store.subscribe(
      (state) => state.microphoneDenialOpen,
      () => {
        if (answer()) {
          unsubscribe();
        }
      },
    );
  });

export type EngineMicrophoneAccess = {
  request: () => Promise<boolean>;
  canOpenSettings: () => boolean;
  openSettings: () => void;
  recheck: () => Promise<void>;
  dismiss: () => void;
};

export type CreateEngineMicrophoneAccessOptions = {
  store: Store<EngineState>;
  audioSession: EngineAudioSession;
};

export const createEngineMicrophoneAccess = (
  options: CreateEngineMicrophoneAccessOptions,
): EngineMicrophoneAccess => {
  const { store, audioSession } = options;
  let checking: Promise<void> | undefined = undefined;

  const tryMicrophone = async (): Promise<boolean> => {
    try {
      const microphone = await openKnownMicrophone(
        audioSession,
        store.get().microphoneDeviceId,
      );
      audioSession.closeMicrophone(microphone);
      clearMicrophoneDenial(store);
      return true;
    } catch (error) {
      if (reportMicrophoneFailure(store, audioSession, error)) {
        return false;
      }
      console.error('Failed to check the microphone', error);
      return true;
    }
  };

  const check = async () => {
    if (audioSession.checkMicrophoneAccess) {
      if (await audioSession.checkMicrophoneAccess()) {
        clearMicrophoneDenial(store);
      }
      return;
    }
    await tryMicrophone();
  };

  return {
    request: async () => {
      if (await audioSession.checkMicrophoneAccess?.()) {
        clearMicrophoneDenial(store);
        return true;
      }
      if (await tryMicrophone()) {
        return true;
      }
      return whenDenialAnswered(store);
    },
    canOpenSettings: () => {
      const denial = store.get().microphoneDenial;
      return (
        denial !== undefined && audioSession.canOpenMicrophoneSettings(denial)
      );
    },
    openSettings: () => {
      const denial = store.get().microphoneDenial;
      if (denial !== undefined) {
        audioSession.openMicrophoneSettings(denial);
      }
    },
    recheck: async () => {
      checking ??= check().finally(() => {
        checking = undefined;
      });
      await checking;
    },
    dismiss: () => {
      store.update((state) => {
        state.microphoneDenialOpen = false;
      });
    },
  };
};
