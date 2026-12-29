import { type SongSpan } from './coverage.es.js';
import { type FoundPlace } from './places.cross.js';

export type Place = FoundPlace & {
  piece: SongSpan;
};
