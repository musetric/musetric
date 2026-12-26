import { type HeardRun } from '@musetric/engine';

export type HeardPiece = {
  tryId: string;
  runs: HeardRun[];
  gainDb: number;
  toSeconds: number;
};
