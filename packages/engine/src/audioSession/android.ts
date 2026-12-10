import { z } from 'zod';
import {
  type EngineAudioSession,
  microphoneAccessDenied,
} from './engineAudioSession.js';
import {
  createNativeDeviceChanges,
  nativePortSchema,
  toNativeAudioDevices,
} from './nativeCapture.js';

const clockProbeCount = 9;

const devicesSchema = z.object({
  inputs: z.array(nativePortSchema),
  outputs: z.array(nativePortSchema),
  defaultInput: z.string().optional(),
  defaultOutput: z.string().optional(),
});

const messageSchema = z.union([
  z.object({ id: z.number(), error: z.string() }),
  z.object({ id: z.number(), result: z.unknown() }),
  z.object({ type: z.literal('devicechange') }),
]);

export type AndroidAudio = {
  postMessage: (message: string) => void;
  addEventListener: (
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void,
  ) => void;
};

type AndroidClock = {
  now: () => number;
};

type AndroidAudioWindow = Window & {
  MusetricAudio?: AndroidAudio;
  MusetricClock?: AndroidClock;
};

export const readAndroidAudio = (): AndroidAudio | undefined => {
  const target: AndroidAudioWindow = window;
  return target.MusetricAudio;
};

const measureClockOffset = (clock: AndroidClock) => {
  let bestSpan = Infinity;
  let offset = 0;
  for (let index = 0; index < clockProbeCount; index += 1) {
    const before = performance.now();
    const native = clock.now();
    const after = performance.now();
    if (after - before < bestSpan) {
      bestSpan = after - before;
      offset = native - (before + after) / 2;
    }
  }
  return offset;
};

export const readAndroidClockOffset = (): number | undefined => {
  const target: AndroidAudioWindow = window;
  const clock = target.MusetricClock;
  return clock ? measureClockOffset(clock) : undefined;
};

const accessSchema = z.object({
  granted: z.boolean(),
});

const preparedSchema = z.object({
  model: z.string(),
  builtInIds: z.array(z.string()),
});

const volumeSchema = z.object({
  volume: z.number(),
  steps: z.number(),
});

type AndroidAudioCommand =
  | { type: 'devices' }
  | { type: 'access' }
  | { type: 'prepareNativeInput' }
  | { type: 'volume' }
  | { type: 'setVolume'; volume: number }
  | { type: 'openSettings' };

type PendingRequest = {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
};

export const createAndroidAudioSession = (
  android: AndroidAudio,
): EngineAudioSession => {
  const pending = new Map<number, PendingRequest>();
  const deviceChanges = createNativeDeviceChanges();
  let nextRequestId = 0;

  const request = async (command: AndroidAudioCommand) =>
    new Promise<unknown>((resolve, reject) => {
      nextRequestId += 1;
      pending.set(nextRequestId, { resolve, reject });
      android.postMessage(JSON.stringify({ ...command, id: nextRequestId }));
    });

  android.addEventListener('message', (event) => {
    const { data } = event;
    if (typeof data !== 'string') {
      return;
    }
    const message = messageSchema.parse(JSON.parse(data));
    if ('type' in message) {
      deviceChanges.notify();
      return;
    }
    const waiting = pending.get(message.id);
    pending.delete(message.id);
    if ('error' in message) {
      waiting?.reject(new Error(message.error));
    } else {
      waiting?.resolve(message.result);
    }
  });

  return {
    openMicrophone: async () =>
      Promise.reject(
        new Error('The Android app hears its microphone through the engine'),
      ),
    closeMicrophone: () => undefined,
    routesOutputBySystem: true,
    enumerateDevices: async () => {
      const reply = devicesSchema.parse(await request({ type: 'devices' }));
      return [
        ...toNativeAudioDevices('audioinput', reply.inputs, reply.defaultInput),
        ...toNativeAudioDevices(
          'audiooutput',
          reply.outputs,
          reply.defaultOutput,
        ),
      ];
    },
    subscribeDevices: deviceChanges.subscribe,
    checkMicrophoneAccess: async () =>
      accessSchema.parse(await request({ type: 'access' })).granted,
    prepareNativeInput: async () =>
      preparedSchema.parse(await request({ type: 'prepareNativeInput' })),
    readOutputVolume: async () =>
      volumeSchema.parse(await request({ type: 'volume' })),
    writeOutputVolume: async (volume) =>
      volumeSchema.parse(await request({ type: 'setVolume', volume })),
    readMicrophoneDenial: (error) =>
      error instanceof Error && error.message === microphoneAccessDenied
        ? 'app'
        : undefined,
    canOpenMicrophoneSettings: (denial) => denial === 'app',
    openMicrophoneSettings: () => {
      void request({ type: 'openSettings' }).catch((error: unknown) => {
        console.error('Failed to open the microphone settings', error);
      });
    },
  };
};
