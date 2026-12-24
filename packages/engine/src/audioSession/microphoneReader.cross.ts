import { createMessageChannel } from '@musetric/utils/cross/messageChannel';
import { type HeardClock } from './protocol.cross.js';
import { type CapturedChunk } from './timedChunkPusher.cross.js';

export type MicrophoneReaderOpen = {
  readable: ReadableStream<AudioData>;
  chunks: MessagePort;
  contextSampleRate: number;
};

export type PageTimeAnswer = {
  askedAt: number;
  pageMs: number;
};

export type MicrophoneReaderInboundMethods = {
  askPageTime: (message: { askedAt: number }) => void;
  captured: (message: CapturedChunk) => void;
  roundTrip: (message: { frameCount: number }) => void;
  failed: (message: { reason: string }) => void;
};

export type MicrophoneReaderOutboundMethods = {
  open: (message: MicrophoneReaderOpen) => void;
  tellPageTime: (message: PageTimeAnswer) => void;
  setClock: (message: HeardClock) => void;
  close: () => void;
};

export const microphoneReaderChannel = createMessageChannel<
  MicrophoneReaderInboundMethods,
  MicrophoneReaderOutboundMethods
>({
  inbound: {
    keys: ['askPageTime', 'captured', 'roundTrip', 'failed'],
  },
  outbound: {
    transfers: {
      open: (message) => [message.readable, message.chunks],
    },
    keys: ['open', 'tellPageTime', 'setClock', 'close'],
  },
});
