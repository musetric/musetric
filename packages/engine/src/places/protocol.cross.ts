import { createMessageChannel } from '@musetric/utils/cross/messageChannel';
import { type FoundVoice, type VoiceInput } from './judgeVoice.cross.js';

export type PlacesOutboundMethods = {
  judge: (message: VoiceInput) => void;
};

export type PlacesInboundMethods = {
  judged: (message: FoundVoice) => void;
};

export const placesChannel = createMessageChannel<
  PlacesInboundMethods,
  PlacesOutboundMethods
>({
  inbound: { keys: ['judged'] },
  outbound: { keys: ['judge'] },
});
