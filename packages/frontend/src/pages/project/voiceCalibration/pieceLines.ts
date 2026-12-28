import { type api } from '@musetric/api';
import { type SongPiece } from '@musetric/engine';
import { runUpSeconds } from '../count/runUp.js';

export type SongLine = {
  first: number;
  start: number;
  end: number;
  words: { text: string; start: number; end: number }[];
};

export const getSongLines = (
  subtitle: readonly api.subtitle.Segment[],
): SongLine[] => {
  let first = 0;
  return subtitle
    .filter((segment) => segment.words.length > 0)
    .map((segment) => {
      const { words, end } = segment;
      const line = { first, start: words[0].start, end, words };
      first += words.length;
      return line;
    });
};

export type LitWords = 'none' | 'count' | 'piece';

export type WordsToLight = {
  first: number;
  starts: number[];
};

export const getWordsToLight = (
  lines: readonly SongLine[],
  piece: SongPiece,
  lit: LitWords,
): WordsToLight => {
  const words = lines.flatMap((line) => line.words);
  const { first, last, fromSeconds } = piece;
  const starts = words.map((word) => word.start);
  if (lit === 'piece') {
    return { first, starts: starts.slice(first, last + 1) };
  }
  const runUpFrom = fromSeconds - runUpSeconds;
  const heard = words.findIndex((word) => word.end > runUpFrom);
  return { first: heard, starts: starts.slice(heard, first) };
};

export const isLineOfPiece = (line: SongLine, piece: SongPiece): boolean =>
  line.first <= piece.last && line.first + line.words.length > piece.first;
