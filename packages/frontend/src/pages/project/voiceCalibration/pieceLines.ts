import { type api } from '@musetric/api';
import { type SongPiece } from '@musetric/engine';

export type SongLine = {
  first: number;
  start: number;
  words: { text: string; start: number }[];
};

export const getSongLines = (
  subtitle: readonly api.subtitle.Segment[],
): SongLine[] => {
  let first = 0;
  return subtitle
    .filter((segment) => segment.words.length > 0)
    .map((segment) => {
      const { words } = segment;
      const line = { first, start: words[0].start, words };
      first += words.length;
      return line;
    });
};

export const isLineOfPiece = (line: SongLine, piece: SongPiece): boolean =>
  line.first <= piece.last && line.first + line.words.length > piece.first;
