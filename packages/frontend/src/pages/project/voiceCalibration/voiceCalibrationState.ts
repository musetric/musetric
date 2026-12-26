import { type SongPiece } from '@musetric/engine';
import { type RunUp } from '../count/runUp.js';
import { type HeardPiece } from './heardPiece.js';
import { type VoiceListening } from './playPiece.js';
import { type MissedSinging } from './singing.js';
import { type VoiceHandle } from './voiceHandle.js';

export type Room = 'quiet' | 'loud';

export type VoiceCalibrationState = {
  piece?: SongPiece;
  step: 'open' | 'singing' | 'measuring';
  heard?: HeardPiece;
  missed?: MissedSinging;
  silence?: RunUp;
  room?: Room;
  hand?: number;
  finding?: VoiceHandle;
  listening: VoiceListening;
};

export const initialState: VoiceCalibrationState = {
  step: 'open',
  listening: 'both',
};
