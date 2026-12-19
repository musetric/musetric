import { createMessageChannel } from '@musetric/utils/cross/messageChannel';

export type VoiceLevelHeard = {
  words: number[];
};

export type VoiceLevelInboundMethods = {
  ready: () => void;
  heard: (message: VoiceLevelHeard) => void;
  failed: (message: { message: string }) => void;
};

export type VoiceLevelOutboundMethods = {
  boot: (message: { captureModule: WebAssembly.Module }) => void;
  sing: () => void;
  finish: () => void;
};

export const voiceLevelChannel = createMessageChannel<
  VoiceLevelInboundMethods,
  VoiceLevelOutboundMethods
>({
  inbound: { keys: ['ready', 'heard', 'failed'] },
  outbound: { keys: ['boot', 'sing', 'finish'] },
});

export const voiceLevelProcessorName = 'voice-level-processor';
