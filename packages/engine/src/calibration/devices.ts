import {
  type AudioDevice,
  getRealAudioInputDevices,
  getRealAudioOutputDevices,
  getRecordingLatencyDevicePairKey,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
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

type ShownDevices = {
  inputDeviceId: string | undefined;
  outputDeviceId: string | undefined;
  devicePairKey: string;
};

const resolveNextDevices = (
  state: EngineState,
  devices: AudioDevice[],
  availability: DeviceAvailability,
): ShownDevices => {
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
  return {
    inputDeviceId: nextInputDevice?.deviceId,
    outputDeviceId: nextOutputDevice?.deviceId,
    devicePairKey: getRecordingLatencyDevicePairKey(
      nextInputDevice,
      nextOutputDevice,
    ),
  };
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
  store.update((draft) => {
    if (!inputDeviceAvailable) {
      draft.microphoneDeviceId = undefined;
    }
    if (resetOutput) {
      draft.audioOutputDeviceId = undefined;
    }
  });
  if (resetOutput) {
    try {
      await audioOutput.setDeviceId(undefined);
    } catch (outputError) {
      console.error('Failed to reset audio output', outputError);
    }
  }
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
const listReadLimitMs = 1000;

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
  followChoice: () => void;
  readOutputBreak: (sinceMs: number) => Promise<OutputChange | 'hidden'>;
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
  let left: { devices: ShownDevices | undefined; untilMs: number }[] = [];
  let reads = 0;
  let forgottenReads = 0;

  const listDevices = (audioDevices: AudioDevice[]) => {
    store.update((draft) => {
      draft.audioDevices = audioDevices;
    });
  };

  const resolveDevices = (devices: AudioDevice[]) => {
    const state = store.get();
    const availability = getDeviceAvailability(
      state,
      devices,
      audioOutput.supportsDeviceSelection,
    );
    const next = resolveNextDevices(state, devices, availability);
    return { availability, next };
  };

  const apply = async (): Promise<AudioDevice[]> => {
    reads += 1;
    const read = reads;
    const devices = await audioSession.enumerateDevices();
    if (read <= forgottenReads) {
      return devices;
    }
    const { availability, next } = resolveDevices(devices);
    const { inputChanged, outputChange, pairShown } = readDeviceChanges(
      shown,
      next,
      devices,
    );
    if (outputChange === 'gone') {
      left = [];
    } else if (!shown || outputChange) {
      left = [...left, { devices: shown, untilMs: Date.now() }];
    }
    shown = next;
    listDevices(devices);

    if (pairShown) {
      onDevicePairShown(next.devicePairKey);
    }

    if (inputChanged || outputChange) {
      onActiveDeviceChanged(next.devicePairKey, outputChange);
    }

    const deviceLost =
      !availability.inputDeviceAvailable ||
      !availability.outputDeviceAvailable ||
      !availability.outputSelectionAvailable;
    if (deviceLost) {
      const reset = resetLostDevices(audioOutput, store, availability);
      onDeviceLost(next.devicePairKey);
      await reset;
    }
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

  const readInTime = async (): Promise<AudioDevice[] | undefined> => {
    try {
      return await waitWithTimeout(apply(), listReadLimitMs);
    } catch (error) {
      console.error('Failed to enumerate audio devices', error);
      return undefined;
    }
  };

  return {
    refresh,
    followChoice: () => {
      if (!shown) {
        return;
      }
      const { audioDevices, audioOutputDeviceId } = store.get();
      const { next } = resolveDevices(audioDevices);
      left = [...left, { devices: shown, untilMs: Date.now() }];
      shown = {
        inputDeviceId: shown.inputDeviceId,
        outputDeviceId: audioOutputDeviceId ?? next.outputDeviceId,
        devicePairKey: next.devicePairKey,
      };
    },
    readOutputBreak: async (sinceMs) => {
      const nowMs = Date.now();
      const earlier = left.find(
        (output) =>
          output.untilMs <= nowMs &&
          output.untilMs > sinceMs - (output.devices ? listSettleMs : 0),
      );
      const stood = earlier ? earlier.devices : shown;
      if (!stood) {
        void refresh();
        return 'gone';
      }
      const { outputDeviceId } = stood;
      if (!isShownDeviceId(outputDeviceId)) {
        return 'hidden';
      }
      await new Promise((resolve) => {
        setTimeout(resolve, listSettleMs);
      });
      const devices = await readInTime();
      if (!devices) {
        const { audioDevices } = store.get();
        forgottenReads = reads;
        shown = undefined;
        listDevices([]);
        void apply().catch((error: unknown) => {
          console.error('Failed to enumerate audio devices', error);
          if (!shown) {
            listDevices(audioDevices);
          }
        });
        return 'gone';
      }
      return readOutputChange(outputDeviceId, devices);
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
