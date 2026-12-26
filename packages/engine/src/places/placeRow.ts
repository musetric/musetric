import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import { type Place } from './place.js';

const sameShare = 0.5;

const getLength = (span: SongSpan) => span.end - span.start;

const isSamePiece = (left: SongSpan, right: SongSpan): boolean =>
  getCommonSeconds(left, right) >=
  sameShare * Math.min(getLength(left), getLength(right));

export const toPlaceRow = (worstFirst: readonly Place[]): Place[] => {
  const row: Place[] = [];
  for (const place of worstFirst) {
    if (!row.some((worse) => isSamePiece(worse.piece, place.piece))) {
      row.push(place);
    }
  }
  return row;
};
