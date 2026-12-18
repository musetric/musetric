import {
  refuseMicrophone,
  settleMicrophoneAccess,
} from '../audioSession/access.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';
import {
  openKnownMicrophone,
  resolvePreferredMicrophone,
} from './microphone.js';

type TakeMicrophoneHolder = {
  microphone?: EngineMicrophone;
  stopRequested: boolean;
};

export const openTakeMicrophone = async (
  store: Store<EngineState>,
  audioSession: EngineAudioSession,
  holder: TakeMicrophoneHolder,
) => {
  const { microphoneDeviceId } = store.get();
  try {
    const microphone = await openKnownMicrophone(
      audioSession,
      microphoneDeviceId,
    );
    holder.microphone = microphone;
    settleMicrophoneAccess(store, { status: 'allowed' });
    if (holder.stopRequested) {
      return undefined;
    }

    const devices = await audioSession.enumerateDevices();
    if (microphoneDeviceId !== undefined) {
      return { microphone, devices };
    }
    const preferred = await resolvePreferredMicrophone({
      audioSession,
      microphone,
      devices,
    });
    holder.microphone = preferred;
    return {
      microphone: preferred,
      devices:
        preferred === microphone
          ? devices
          : await audioSession.enumerateDevices(),
    };
  } catch (error) {
    if (refuseMicrophone(store, audioSession, error)) {
      return undefined;
    }
    throw error;
  }
};

type EndTakeOnLossOptions = {
  store: Store<EngineState>;
  microphone: EngineMicrophone;
  isCurrent: () => boolean;
  stop: () => Promise<void>;
};

export const endTakeOnLoss = (options: EndTakeOnLossOptions) => {
  const { store, microphone, isCurrent, stop } = options;
  void microphone.whenLost?.().then(async () => {
    if (!isCurrent()) {
      return;
    }
    store.update((draft) => {
      draft.takeRefusal = 'microphone';
    });
    await stop();
  });
};
