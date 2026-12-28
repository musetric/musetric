import { type SongPiece } from '@musetric/engine';
import { type UnheardVoice } from './findVoice.js';
import { type HeardPiece } from './heardPiece.js';
import { type VoiceListening } from './playPiece.js';
import { type VoiceHandle } from './voiceHandle.js';

export type VoiceCalibrationState = {
  piece?: SongPiece;
  step: 'open' | 'singing' | 'measuring';
  heard?: HeardPiece;
  missed?: UnheardVoice;
  doubt?: UnheardVoice;
  hand?: number;
  finding?: VoiceHandle;
  listening: VoiceListening;
};

export const initialState: VoiceCalibrationState = {
  step: 'open',
  listening: 'both',
};
