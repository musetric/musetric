import {
  type AudioDevice,
  getRealAudioInputDevices,
  getRealAudioOutputDevices,
  getRecordingLatencyDevicePairKey,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';
import { type RouteChange } from './table.js';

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
  store: Store<EngineState>,
  resetOutput: () => Promise<void>,
  availability: DeviceAvailability,
): Promise<void> => {
  const {
    inputDeviceAvailable,
    outputDeviceAvailable,
    outputSelectionAvailable,
  } = availability;
  const outputLost = !outputDeviceAvailable || !outputSelectionAvailable;
  store.update((draft) => {
    if (!inputDeviceAvailable) {
      draft.microphoneDeviceId = undefined;
    }
    if (outputLost) {
      draft.audioOutputDeviceId = undefined;
    }
  });
  if (outputLost) {
    await resetOutput();
  }
};

const isShownDeviceId = (deviceId: string | undefined): deviceId is string =>
  deviceId !== undefined && deviceId !== '';

type Became = RouteChange['became'];

const readBecame = (deviceId: string, devices: AudioDevice[]): Became =>
  devices.some((device) => device.deviceId === deviceId) ? 'takenOver' : 'gone';

const readOutputBecame = (deviceId: string, devices: AudioDevice[]): Became =>
  readBecame(deviceId, getRealAudioOutputDevices(devices));

const listSettleMs = 300;
export const listReadLimitMs = 1000;

type FoundChanges = {
  input?: Became;
  output?: Became;
};

const readChanges = (
  previous: ShownDevices | undefined,
  next: ShownDevices,
  devices: AudioDevice[],
  inputAvailable: boolean,
): FoundChanges => {
  const { inputDeviceId, outputDeviceId } = previous ?? {};
  const inputs = getRealAudioInputDevices(devices);
  const inputLeft =
    isShownDeviceId(inputDeviceId) && inputDeviceId !== next.inputDeviceId;
  const outputLeft =
    isShownDeviceId(outputDeviceId) && outputDeviceId !== next.outputDeviceId;
  const forgottenInput = inputAvailable ? undefined : 'gone';
  return {
    input: inputLeft ? readBecame(inputDeviceId, inputs) : forgottenInput,
    output: outputLeft ? readOutputBecame(outputDeviceId, devices) : undefined,
  };
};

export type RouteDevicesOptions = {
  store: Store<EngineState>;
  audioSession: EngineAudioSession;
  supportsDeviceSelection: boolean;
  outputTellsItself: boolean;
  resetOutput: () => Promise<void>;
  onChanged: (change: RouteChange) => void;
  onPairShown: (devicePairKey: string) => void;
};

export type RouteDevices = {
  refresh: () => Promise<AudioDevice[]>;
  followInputChoice: () => void;
  followOutputChoice: () => void;
  forgetInput: () => void;
  readOutputBreak: (sinceMs: number) => Promise<Became | 'hidden'>;
  start: () => () => void;
};

export const createRouteDevices = (
  options: RouteDevicesOptions,
): RouteDevices => {
  const { store, audioSession, onChanged, onPairShown } = options;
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
      options.supportsDeviceSelection,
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
    const previous = shown;
    const { input, output } = readChanges(
      previous,
      next,
      devices,
      availability.inputDeviceAvailable,
    );
    if (output === 'gone') {
      left = [];
    } else if (!previous || output) {
      left = [...left, { devices: previous, untilMs: Date.now() }];
    }
    shown = next;

    if (output && !options.outputTellsItself) {
      onChanged({ device: 'output', became: output });
    }
    if (input) {
      onChanged({ device: 'microphone', became: input });
    }
    listDevices(devices);
    if (input || output || previous?.devicePairKey !== next.devicePairKey) {
      onPairShown(next.devicePairKey);
    }

    const deviceLost =
      !availability.inputDeviceAvailable ||
      !availability.outputDeviceAvailable ||
      !availability.outputSelectionAvailable;
    if (deviceLost) {
      await resetLostDevices(store, options.resetOutput, availability);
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

  const followChoice = (
    choose: (previous: ShownDevices, next: ShownDevices) => ShownDevices,
  ) => {
    const { next } = resolveDevices(store.get().audioDevices);
    shown &&= choose(shown, next);
    onPairShown(next.devicePairKey);
  };

  return {
    refresh,
    followInputChoice: () => {
      followChoice((previous, next) => ({
        ...next,
        inputDeviceId: store.get().microphoneDeviceId ?? next.inputDeviceId,
        outputDeviceId: previous.outputDeviceId,
      }));
    },
    followOutputChoice: () => {
      followChoice((previous, next) => {
        left = [...left, { devices: previous, untilMs: Date.now() }];
        return {
          ...next,
          inputDeviceId: previous.inputDeviceId,
          outputDeviceId:
            store.get().audioOutputDeviceId ?? next.outputDeviceId,
        };
      });
    },
    forgetInput: () => {
      shown &&= { ...shown, inputDeviceId: undefined };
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
      return readOutputBecame(outputDeviceId, devices);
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
