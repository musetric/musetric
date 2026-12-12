import { createMessageChannel } from '@musetric/utils/cross/messageChannel';

export type MicrophoneBoot = {
  captureModule: WebAssembly.Module;
};

export type TimedMicrophoneChunk = {
  frame: number;
  at: number;
  sampleRate: number;
  samples: Float32Array;
};

export type TimedMicrophoneInboundMethods = {
  ready: () => void;
};

export type TimedMicrophoneOutboundMethods = {
  boot: (message: MicrophoneBoot) => void;
  push: (message: TimedMicrophoneChunk) => void;
};

export const timedMicrophoneChannel = createMessageChannel<
  TimedMicrophoneInboundMethods,
  TimedMicrophoneOutboundMethods
>({
  inbound: {
    keys: ['ready'],
  },
  outbound: {
    transfers: {
      push: (message) => [message.samples.buffer],
    },
    keys: ['boot', 'push'],
  },
});

export const timedMicrophoneProcessorName = 'timed-microphone-processor';
