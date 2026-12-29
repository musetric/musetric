import { type api } from '@musetric/api';
import { type SongPiece } from '@musetric/engine';

export type SongLine = {
  first: number;
  segment: api.subtitle.Segment;
};

export const getSongLines = (
  subtitle: readonly api.subtitle.Segment[],
): SongLine[] => {
  let first = 0;
  return subtitle
    .filter((segment) => segment.words.length > 0)
    .map((segment) => {
      const line = { first, segment };
      first += segment.words.length;
      return line;
    });
};

export const isLineOfPiece = (line: SongLine, piece: SongPiece): boolean =>
  line.first <= piece.last &&
  line.first + line.segment.words.length > piece.first;
