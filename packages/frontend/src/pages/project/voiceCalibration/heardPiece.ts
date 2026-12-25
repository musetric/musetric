import { type HeardRun } from '@musetric/engine';

const audibleDb = 0.75;

export type SungPiece = {
  runs: HeardRun[];
  gainDb: number;
};

export type HeardPiece = {
  offsetDb: number;
  addedDb: number;
  raisedDb: number;
};

export const isAsLoud = (heard: HeardPiece): boolean =>
  Math.abs(heard.offsetDb + heard.addedDb) < audibleDb;
