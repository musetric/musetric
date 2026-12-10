import { Channel } from '@tauri-apps/api/core';
import { z } from 'zod';
import { call } from '../native/bridge.js';
import {
  type EngineAudioSession,
  microphoneAccessDenied,
} from './engineAudioSession.js';
import {
  createNativeDeviceChanges,
  type NativePort,
  nativePortSchema,
  toNativeAudioDevices,
} from './nativeCapture.js';

const devicesSchema = z.object({
  inputs: z.array(nativePortSchema),
  defaultInput: z.string().optional(),
  outputs: z.array(nativePortSchema),
  defaultOutput: z.string().optional(),
});

const accessSchema = z.boolean();

const phoneSchema = z.object({
  model: z.string(),
  builtInIds: z.array(z.string()),
});

const volumeSchema = z.object({
  volume: z.number(),
  steps: z.number(),
});

export const createEngineDevices = (
  web: EngineAudioSession,
): EngineAudioSession => {
  const deviceChanges = createNativeDeviceChanges();
  let lastListedOutputs: NativePort[] = [];
  void call('watch_devices', {
    onChange: new Channel<unknown>(deviceChanges.notify),
  }).catch((error: unknown) => {
    console.error('Failed to watch the audio devices', error);
  });

  return {
    ...web,
    openMicrophone: async () =>
      Promise.reject(new Error('The native engine opens the microphone')),
    enumerateDevices: async () => {
      const { inputs, defaultInput, outputs, defaultOutput } =
        devicesSchema.parse(await call('audio_devices'));
      if (outputs.length > 0) {
        lastListedOutputs = outputs;
      }
      return [
        ...toNativeAudioDevices('audioinput', inputs, defaultInput),
        ...toNativeAudioDevices(
          'audiooutput',
          lastListedOutputs,
          defaultOutput ?? lastListedOutputs[0]?.id,
        ),
      ];
    },
    subscribeDevices: deviceChanges.subscribe,
    checkMicrophoneAccess: async () =>
      accessSchema.parse(await call('microphone_access')),
    prepareNativeInput: async () =>
      phoneSchema.parse(await call('prepare_input')),
    readOutputVolume: async () =>
      volumeSchema.nullable().parse(await call('output_volume')) ?? undefined,
    writeOutputVolume: async (volume) =>
      volumeSchema.parse(await call('set_output_volume', { volume })),
    readMicrophoneDenial: (error) =>
      error instanceof Error && error.message === microphoneAccessDenied
        ? 'app'
        : undefined,
    canOpenMicrophoneSettings: (denial) => denial === 'app',
    openMicrophoneSettings: () => {
      void call('open_microphone_settings').catch((error: unknown) => {
        console.error('Failed to open the microphone settings', error);
      });
    },
  };
};
