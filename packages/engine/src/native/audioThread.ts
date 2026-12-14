import { type PlayerAudioThread } from '../player/audioThread.js';
import { type NativeBridge } from './bridge.js';
import { createDirectChannel } from './directChannel.js';
import { createNativeInput } from './input.js';
import { type NativeOutputClock } from './outputClock.js';
import { createNativeRuntime } from './runtime.js';

export type NativeAudioThreadOptions = {
  bridge: NativeBridge;
  outputClock: NativeOutputClock;
  sampleRate: number;
};

export const createNativeAudioThread =
  (options: NativeAudioThreadOptions) =>
  async (): Promise<PlayerAudioThread> => {
    const channel = createDirectChannel();
    const runtime = createNativeRuntime({
      bridge: options.bridge,
      port: channel.port2,
      onOpened: (opened) => {
        options.outputClock.open(opened.clockOffsetMs);
      },
      onClock: options.outputClock.update,
      onReopened: options.outputClock.reopen,
    });
    return Promise.resolve({
      sampleRate: options.sampleRate,
      port: channel.port1,
      createChannel: createDirectChannel,
      running: () => true,
      watchRunning: () => () => undefined,
      onError: () => undefined,
      input: createNativeInput(options.bridge),
      close: () => {
        channel.port1.close();
        runtime.close();
        options.outputClock.close();
      },
    });
  };
