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

const isShownDeviceId = (deviceId: string | undefined): deviceId is string =>
  deviceId !== undefined && deviceId !== '';

export type OutputChange = 'gone' | 'takenOver';

const readOutputChange = (
  previousOutputDeviceId: string,
  devices: AudioDevice[],
): OutputChange => {
  const stays = getRealAudioOutputDevices(devices).some(
    (device) => device.deviceId === previousOutputDeviceId,
  );
  return stays ? 'takenOver' : 'gone';
};

const listSettleMs = 300;

type ShownDevices = {
  inputDeviceId: string | undefined;
  outputDeviceId: string | undefined;
  devicePairKey: string;
};

const readDeviceChanges = (
  previous: ShownDevices | undefined,
  next: ShownDevices,
  devices: AudioDevice[],
) => {
  const previousInputDeviceId = previous?.inputDeviceId;
  const previousOutputDeviceId = previous?.outputDeviceId;
  const inputChanged =
    isShownDeviceId(previousInputDeviceId) &&
    previousInputDeviceId !== next.inputDeviceId;
  const outputChange =
    isShownDeviceId(previousOutputDeviceId) &&
    previousOutputDeviceId !== next.outputDeviceId
      ? readOutputChange(previousOutputDeviceId, devices)
      : undefined;
  const pairShown =
    previous === undefined ||
    (!inputChanged &&
      outputChange === undefined &&
      next.devicePairKey !== previous.devicePairKey);
  return { inputChanged, outputChange, pairShown };
};

export type CalibrationDevicesOptions = {
  store: Store<EngineState>;
  audioOutput: EngineAudioOutput;
  audioSession: EngineAudioSession;
  onDevicePairShown: (devicePairKey: string) => void;
  onDeviceLost: (devicePairKey: string) => void;
  onActiveDeviceChanged: (
    devicePairKey: string,
    outputChange: OutputChange | undefined,
  ) => void;
};

export type CalibrationDevices = {
  refresh: () => Promise<AudioDevice[]>;
  readOutputBreak: () => Promise<OutputChange | 'hidden'>;
  start: () => () => void;
};

export const createCalibrationDevices = (
  options: CalibrationDevicesOptions,
): CalibrationDevices => {
  const {
    store,
    audioOutput,
    audioSession,
    onDevicePairShown,
    onDeviceLost,
    onActiveDeviceChanged,
  } = options;
  let shown: ShownDevices | undefined = undefined;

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
    const next: ShownDevices = {
      inputDeviceId: nextInputDevice?.deviceId,
      outputDeviceId: nextOutputDevice?.deviceId,
      devicePairKey: nextDevicePairKey,
    };
    const { inputChanged, outputChange, pairShown } = readDeviceChanges(
      shown,
      next,
      devices,
    );

    store.update((draft) => {
      draft.audioDevices = devices;
    });

    if (pairShown) {
      onDevicePairShown(nextDevicePairKey);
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

    shown = next;
    return devices;
  };

  const refresh = async (): Promise<AudioDevice[]> => {
    try {
      return await apply();
    } catch (error) {
      console.error('Failed to enumerate audio devices', error);
      return store.get().audioDevices;
    }
  };

  return {
    refresh,
    readOutputBreak: async () => {
      const outputDeviceId = shown?.outputDeviceId;
      if (!isShownDeviceId(outputDeviceId)) {
        return 'hidden';
      }
      await new Promise((resolve) => {
        setTimeout(resolve, listSettleMs);
      });
      return readOutputChange(outputDeviceId, await refresh());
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
