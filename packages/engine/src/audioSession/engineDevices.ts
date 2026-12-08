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
});

const accessSchema = z.boolean();

export const createEngineDevices = (
  web: EngineAudioSession,
): EngineAudioSession => {
  const deviceChanges = createNativeDeviceChanges();
  let lastListedOutputs: NativePort[] = [];
  void call('watch_devices', {
    onChange: new Channel<null>(deviceChanges.notify),
  }).catch((error: unknown) => {
    console.error('Failed to watch the audio devices', error);
  });

  return {
    ...web,
    openMicrophone: async () =>
      Promise.reject(new Error('The native engine opens the microphone')),
    enumerateDevices: async () => {
      const { inputs, defaultInput, outputs } = devicesSchema.parse(
        await call('audio_devices'),
      );
      if (outputs.length > 0) {
        lastListedOutputs = outputs;
      }
      return [
        ...toNativeAudioDevices('audioinput', inputs, defaultInput),
        ...toNativeAudioDevices(
          'audiooutput',
          lastListedOutputs,
          lastListedOutputs[0]?.id,
        ),
      ];
    },
    subscribeDevices: deviceChanges.subscribe,
    checkMicrophoneAccess: async () =>
      accessSchema.parse(await call('microphone_access')),
    prepareNativeInput: async () =>
      Promise.resolve({ model: '', builtInIds: [] }),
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
