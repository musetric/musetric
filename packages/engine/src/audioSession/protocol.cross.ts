import { createMessageChannel } from '@musetric/utils/cross/messageChannel';
import { type EmptyPortMethods } from '@musetric/utils/cross/messagePort';

export type MicrophoneBoot = {
  captureModule: WebAssembly.Module;
  chunks: MessagePort;
};

export type TimedMicrophoneInboundMethods = {
  ready: () => void;
};

export type TimedMicrophoneOutboundMethods = {
  boot: (message: MicrophoneBoot) => void;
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
      boot: (message) => [message.chunks],
    },
    keys: ['boot'],
  },
});

export type TimedMicrophoneChunk = {
  frame: number;
  at: number;
  sampleRate: number;
  samples: Float32Array;
};

export type TimedChunksOutboundMethods = {
  push: (message: TimedMicrophoneChunk) => void;
};

export const timedChunksChannel = createMessageChannel<
  EmptyPortMethods,
  TimedChunksOutboundMethods
>({
  inbound: {
    keys: [],
  },
  outbound: {
    transfers: {
      push: (message) => [message.samples.buffer],
    },
    keys: ['push'],
  },
});

export const timedMicrophoneProcessorName = 'timed-microphone-processor';

export type HeardClock = {
  renderAhead: number;
  heardOffset: number;
};
