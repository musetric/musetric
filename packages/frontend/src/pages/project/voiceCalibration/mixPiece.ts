import { engine } from '../../../engine/engine.js';

export type VoiceListening = 'both' | 'you' | 'singer';

export const mixPiece = (listening: VoiceListening, voice: number): void => {
  engine.player.setTrackVolume('instrumental', 1);
  engine.player.setTrackVolume('backing', 1);
  engine.player.setTrackVolume('lead', listening === 'you' ? 0 : 1);
  engine.player.setTrackVolume('recording', listening === 'singer' ? 0 : voice);
};
