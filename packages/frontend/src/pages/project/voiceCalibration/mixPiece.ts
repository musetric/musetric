import { engine } from '../../../engine/engine.js';

const setMix = (stems: number, lead: number, recording: number) => {
  engine.player.setTrackVolume('instrumental', stems);
  engine.player.setTrackVolume('backing', stems);
  engine.player.setTrackVolume('lead', lead);
  engine.player.setTrackVolume('recording', recording);
};

export type VoiceListening = 'both' | 'you' | 'singer';

export const mixPiece = (listening: VoiceListening, voice: number): void => {
  const volumes: Record<VoiceListening, [number, number, number]> = {
    both: [1, 1, voice],
    you: [0, 0, voice],
    singer: [0, 1, 0],
  };
  setMix(...volumes[listening]);
};
