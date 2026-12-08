import { toAudioDevices } from '@musetric/audio/recording';
import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import {
  Channel,
  invoke,
  type InvokeArgs,
  isTauri,
} from '@tauri-apps/api/core';
import { z } from 'zod';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { probeClockOffset } from './clockOffset.js';
import {
  matchDesktopInputs,
  toNativeInputId,
  toPageInputId,
} from './desktopInputs.js';
import { type DesktopSystem, readDesktopSystem } from './desktopSystem.js';
import {
  type EngineAudioSession,
  microphoneAccessDenied,
} from './engineAudioSession.js';
import { createMeasureCapture } from './measureCapture.js';
import {
  createNativeDeviceChanges,
  createNativeMicrophones,
  type NativeCapture,
  nativePortSchema,
  nativeStartSchema,
  toNativeAudioDevices,
} from './nativeCapture.js';
import {
  canOpenWebMicrophoneSettings,
  openWebMicrophoneSettings,
} from './settings.js';
import { type CapturedListeners } from './timedMicrophone.js';

const measure = import.meta.env.frontendMeasure === 'true';

export const deviceListingLimitMs = 3000;

const hearsNativeInput: Record<DesktopSystem, boolean> = {
  windows: true,
  macos: true,
};

const devicesSchema = z.object({
  inputs: z.array(nativePortSchema),
  defaultInput: z.string().optional(),
  outputs: z.array(nativePortSchema).optional(),
  defaultOutput: z.string().optional(),
});

const clockSchema = z.number();

type DesktopMicrophoneCommand =
  'clock' | 'devices' | 'start' | 'stop' | 'watch';

const request = async (command: DesktopMicrophoneCommand, args?: InvokeArgs) =>
  invoke<unknown>(`plugin:microphone|${command}`, args).catch(
    (error: unknown) => {
      throw typeof error === 'string' ? new Error(error) : error;
    },
  );

export const hasDesktopMicrophone = () =>
  isTauri() && readDesktopSystem() !== undefined;

const readDevices = async () => {
  const [reply, devices] = await Promise.all([
    request('devices'),
    navigator.mediaDevices.enumerateDevices().then(toAudioDevices),
  ]);
  const { inputs, defaultInput, outputs, defaultOutput } =
    devicesSchema.parse(reply);
  return {
    inputs: matchDesktopInputs(inputs, devices),
    defaultInput,
    outputs: outputs
      ? toNativeAudioDevices('audiooutput', outputs, defaultOutput)
      : devices.filter((device) => device.kind === 'audiooutput'),
  };
};

const capture: NativeCapture = {
  readClockOffset: async () =>
    probeClockOffset(async () => clockSchema.parse(await request('clock'))),
  start: async (captureRequest, receive) => {
    const { deviceId, sampleRate } = captureRequest;
    const { inputs } = await readDevices();
    const reply = nativeStartSchema.parse(
      await request('start', {
        deviceId: toNativeInputId(inputs, deviceId),
        sampleRate,
        onChunk: new Channel<ArrayBuffer>(receive),
      }),
    );
    return { ...reply, deviceId: toPageInputId(inputs, reply.deviceId) };
  },
  stop: async () => request('stop'),
};

export const createDesktopAudioSession = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  listeners: CapturedListeners,
): EngineAudioSession => {
  const { onCaptured, onMeasured } = listeners;
  const system = readDesktopSystem();
  const deviceChanges = createNativeDeviceChanges();
  const microphones = createNativeMicrophones({
    getContext,
    outputClock,
    onCaptured,
    capture,
  });
  const measureCapture =
    measure && onMeasured
      ? createMeasureCapture(capture, onMeasured)
      : undefined;

  void request('watch', {
    onChange: new Channel<null>(deviceChanges.notify),
  }).catch((error: unknown) => {
    console.error('Failed to watch the microphones', error);
  });
  navigator.mediaDevices.addEventListener('devicechange', deviceChanges.notify);

  return {
    openMicrophone: microphones.open,
    closeMicrophone: microphones.close,
    ...(measureCapture && { openMeasureCapture: measureCapture.open }),
    enumerateDevices: async () => {
      const { inputs, defaultInput, outputs } = await readDevices();
      return [
        ...toNativeAudioDevices(
          'audioinput',
          inputs.map((input) => input.port),
          defaultInput && toPageInputId(inputs, defaultInput),
        ),
        ...outputs,
      ];
    },
    subscribeDevices: deviceChanges.subscribe,
    ...(system &&
      hearsNativeInput[system] && {
        prepareNativeInput: async () => {
          const listed = await waitWithTimeout(
            readDevices(),
            deviceListingLimitMs,
          );
          if (!listed) {
            throw new Error(
              `The system did not list its devices in ${deviceListingLimitMs} ms`,
            );
          }
          const { inputs } = listed;
          return {
            model: '',
            builtInIds: [],
            ids: {
              toNative: (pageId) => toNativeInputId(inputs, pageId),
              toPage: (nativeId) => toPageInputId(inputs, nativeId),
            },
          };
        },
      }),
    readMicrophoneDenial: (error) =>
      error instanceof Error && error.message === microphoneAccessDenied
        ? 'system'
        : undefined,
    canOpenMicrophoneSettings: canOpenWebMicrophoneSettings,
    openMicrophoneSettings: openWebMicrophoneSettings,
  };
};
