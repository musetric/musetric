import { type EngineOutputClock } from '../audioOutput/outputClock.js';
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
import { wakeOutput } from './outputWake.js';

type TakeMicrophoneHolder = {
  microphone?: EngineMicrophone;
  stopRequested: boolean;
  stopped: PromiseWithResolvers<void>;
};

export const isStopRequested = (holder: TakeMicrophoneHolder) =>
  holder.stopRequested;

export const closeTakeMicrophone = (
  audioSession: EngineAudioSession,
  holder: TakeMicrophoneHolder,
) => {
  if (holder.microphone) {
    audioSession.closeMicrophone(holder.microphone);
    holder.microphone = undefined;
  }
};

const openTakeMicrophone = async (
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
    const devices = await audioSession.enumerateDevices();
    if (isStopRequested(holder)) {
      return undefined;
    }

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

export type PrepareTakeMicrophoneOptions = {
  store: Store<EngineState>;
  audioSession: EngineAudioSession;
  outputClock: EngineOutputClock;
  holder: TakeMicrophoneHolder;
};

const openSettled = async (options: PrepareTakeMicrophoneOptions) => {
  const { store, audioSession, outputClock, holder } = options;
  const isWanted = () => !isStopRequested(holder);
  if (!(await wakeOutput(store, outputClock, isWanted)) || !isWanted()) {
    return undefined;
  }
  const opened = await openTakeMicrophone(store, audioSession, holder);
  if (!opened || !isWanted()) {
    return undefined;
  }
  await opened.microphone.whenSettled?.();
  await outputClock.whenSettled();
  await opened.microphone.whenInputLatencyMeasured();
  return opened;
};

const closeOnceOpened = async (
  options: PrepareTakeMicrophoneOptions,
  preparing: Promise<unknown>,
) => {
  try {
    await preparing;
  } catch (error) {
    console.error('The microphone of a stopped take did not open', error);
  } finally {
    closeTakeMicrophone(options.audioSession, options.holder);
  }
};

export const prepareTakeMicrophone = async (
  options: PrepareTakeMicrophoneOptions,
) => {
  const { holder } = options;
  const preparing = openSettled(options);
  const opened = await Promise.race([preparing, holder.stopped.promise]);
  if (isStopRequested(holder)) {
    void closeOnceOpened(options, preparing);
    return undefined;
  }
  return opened;
};
