import { type HeardRun } from '@musetric/engine';

const audibleDb = 0.75;

export type HeardPiece = {
  runs: HeardRun[];
  offsetDb: number;
  addedDb: number;
};

export const isAsLoud = (heard: HeardPiece): boolean =>
  Math.abs(heard.offsetDb + heard.addedDb) < audibleDb;
