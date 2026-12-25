import { type api } from '@musetric/api';
import { type SongPiece } from '@musetric/engine';

export type SongLine = {
  start: number;
  text: string;
  words: { text: string; start: number }[];
};

export const getSongLines = (
  subtitle: readonly api.subtitle.Segment[],
): SongLine[] =>
  subtitle
    .filter((segment) => segment.words.length > 0)
    .map((segment) => ({
      start: segment.words[0].start,
      text: segment.words.map((word) => word.text).join(' '),
      words: segment.words,
    }));

export const getPieceLines = (
  lines: readonly SongLine[],
  piece: SongPiece,
): SongLine[] => {
  let first = 0;
  return lines.flatMap((line) => {
    const from = first;
    first += line.words.length;
    const words = line.words.slice(
      Math.max(0, piece.first - from),
      Math.max(0, piece.last + 1 - from),
    );
    return words.length > 0 ? [{ ...line, words }] : [];
  });
};
