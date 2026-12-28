import { type HeardRun } from '@musetric/engine';
import { type VoiceAdvice } from './findVoice.js';

export type HeardPiece = {
  tryId: string;
  runs: HeardRun[];
  gainDb: number;
  toSeconds: number;
  advice?: VoiceAdvice;
};
