import { type SongSpan } from './coverage.es.js';

export type WeighedSpan = SongSpan & {
  weight: number;
};

export const compareWorst = (left: WeighedSpan, right: WeighedSpan): number =>
  right.weight - left.weight || left.start - right.start;
