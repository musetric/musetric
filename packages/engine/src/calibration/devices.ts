import {
  type AudioDevice,
  getRealAudioInputDevices,
  getRealAudioOutputDevices,
  getRecordingLatencyDevicePairKey,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

type DeviceAvailability = {
  inputDeviceAvailable: boolean;
  outputDeviceAvailable: boolean;
  outputSelectionAvailable: boolean;
};

const getDeviceAvailability = (
  state: EngineState,
  devices: AudioDevice[],
  outputSelectionSupported: boolean,
): DeviceAvailability => {
  const realInputDevices = getRealAudioInputDevices(devices);
  const realOutputDevices = getRealAudioOutputDevices(devices);
  const inputDeviceAvailable =
    state.microphoneDeviceId === undefined ||
    realInputDevices.some(
      (device) => device.deviceId === state.microphoneDeviceId,
    );
  const outputDeviceAvailable =
    state.audioOutputDeviceId === undefined ||
    realOutputDevices.some(
      (device) => device.deviceId === state.audioOutputDeviceId,
    );
  const outputSelectionAvailable =
    outputSelectionSupported || state.audioOutputDeviceId === undefined;
  return {
    inputDeviceAvailable,
    outputDeviceAvailable,
    outputSelectionAvailable,
  };
};

const resolveNextDevices = (
  state: EngineState,
  devices: AudioDevice[],
  availability: DeviceAvailability,
) => {
  const nextMicrophoneDeviceId = availability.inputDeviceAvailable
    ? state.microphoneDeviceId
    : undefined;
  const nextOutputDeviceId =
    availability.outputDeviceAvailable && availability.outputSelectionAvailable
      ? state.audioOutputDeviceId
      : undefined;
  const nextInputDevice = resolveAudioInputDevice(devices, {
    explicitDeviceId: nextMicrophoneDeviceId,
  });
  const nextOutputDevice = resolveAudioOutputDevice(devices, {
    explicitDeviceId: nextOutputDeviceId,
  });
  return { nextInputDevice, nextOutputDevice };
};

const resetLostDevices = async (
  audioOutput: EngineAudioOutput,
  store: Store<EngineState>,
  availability: DeviceAvailability,
): Promise<void> => {
  const {
    inputDeviceAvailable,
    outputDeviceAvailable,
    outputSelectionAvailable,
  } = availability;
  const resetOutput = !outputDeviceAvailable || !outputSelectionAvailable;
  if (resetOutput) {
    try {
      await audioOutput.setDeviceId(undefined);
    } catch (outputError) {
      console.error('Failed to reset audio output', outputError);
    }
  }
  store.update((draft) => {
    if (!inputDeviceAvailable) {
      draft.microphoneDeviceId = undefined;
    }
    if (resetOutput) {
      draft.audioOutputDeviceId = undefined;
    }
  });
};

export type OutputChange = 'lost' | 'takenOver';

const readOutputChange = (
  previousOutputDeviceId: string | undefined,
  devices: AudioDevice[],
): OutputChange => {
  const stays = getRealAudioOutputDevices(devices).some(
    (device) => device.deviceId === previousOutputDeviceId,
  );
  return previousOutputDeviceId === undefined || stays ? 'takenOver' : 'lost';
};

export type CalibrationDevicesOptions = {
  store: Store<EngineState>;
  audioOutput: EngineAudioOutput;
  audioSession: EngineAudioSession;
  onInitialDevicePair: (devicePairKey: string) => void;
  onDeviceLost: (devicePairKey: string) => void;
  onActiveDeviceChanged: (
    devicePairKey: string,
    outputChange: OutputChange | undefined,
  ) => void;
};

export type CalibrationDevices = {
  refresh: () => Promise<AudioDevice[]>;
  start: () => () => void;
};

export const createCalibrationDevices = (
  options: CalibrationDevicesOptions,
): CalibrationDevices => {
  const {
    store,
    audioOutput,
    audioSession,
    onInitialDevicePair,
    onDeviceLost,
    onActiveDeviceChanged,
  } = options;
  let initialized = false;
  let previousInputDeviceId: string | undefined = undefined;
  let previousOutputDeviceId: string | undefined = undefined;

  const apply = async (): Promise<AudioDevice[]> => {
    const devices = await audioSession.enumerateDevices();
    const state = store.get();
    const availability = getDeviceAvailability(
      state,
      devices,
      audioOutput.supportsDeviceSelection,
    );
    const { nextInputDevice, nextOutputDevice } = resolveNextDevices(
      state,
      devices,
      availability,
    );
    const nextDevicePairKey = getRecordingLatencyDevicePairKey(
      nextInputDevice,
      nextOutputDevice,
    );
    const isInitial = !initialized;
    const inputChanged =
      initialized && previousInputDeviceId !== nextInputDevice?.deviceId;
    const outputChange =
      initialized && previousOutputDeviceId !== nextOutputDevice?.deviceId
        ? readOutputChange(previousOutputDeviceId, devices)
        : undefined;

    store.update((draft) => {
      draft.audioDevices = devices;
    });

    if (isInitial) {
      onInitialDevicePair(nextDevicePairKey);
    }

    if (inputChanged || outputChange) {
      onActiveDeviceChanged(nextDevicePairKey, outputChange);
    }

    const deviceLost =
      !availability.inputDeviceAvailable ||
      !availability.outputDeviceAvailable ||
      !availability.outputSelectionAvailable;
    if (deviceLost) {
      await resetLostDevices(audioOutput, store, availability);
      onDeviceLost(nextDevicePairKey);
    }

    initialized = true;
    previousInputDeviceId = nextInputDevice?.deviceId;
    previousOutputDeviceId = nextOutputDevice?.deviceId;
    return devices;
  };

  return {
    refresh: async () => {
      try {
        return await apply();
      } catch (error) {
        console.error('Failed to enumerate audio devices', error);
        return store.get().audioDevices;
      }
    },
    start: () => {
      const listener = () => {
        void apply().catch((error: unknown) => {
          console.error('Failed to refresh audio devices', error);
        });
      };
      const unsubscribe = audioSession.subscribeDevices(listener);
      void apply().catch((error: unknown) => {
        console.error('Failed to refresh audio devices', error);
      });
      return unsubscribe;
    },
  };
};
