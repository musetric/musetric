import { type api } from '@musetric/api';
import { readSungBlocks } from './lead.js';

export const leastPieceSungSeconds = 8;
const restSeconds = 0.25;
const airSeconds = 0.3;

export type SongWord = {
  start: number;
  end: number;
  endsLine: boolean;
};

const createSungCount = (
  words: readonly SongWord[],
  lead: api.leadLoudness.get.Response | undefined,
) => {
  const blocks = lead && readSungBlocks(lead);
  if (!blocks) {
    return (first: number, last: number) =>
      words
        .slice(first, last + 1)
        .reduce((sum, word) => sum + word.end - word.start, 0);
  }
  const { blockSeconds } = lead;
  const until = [0];
  for (const [block, sung] of blocks.entries()) {
    until.push(until[block] + (sung ? blockSeconds : 0));
  }
  const at = (seconds: number) =>
    until[
      Math.min(blocks.length, Math.max(0, Math.round(seconds / blockSeconds)))
    ];
  return (first: number, last: number) =>
    at(words[last].end) - at(words[first].start);
};

export type SongPiece = {
  first: number;
  last: number;
  fromSeconds: number;
  toSeconds: number;
  sungSeconds: number;
};

export type SongPieceSide = 'before' | 'after';

export type SongPieces = {
  startingAt: (seconds: number) => SongPiece;
  startingWithLineAt: (seconds: number) => SongPiece;
  beside: (piece: SongPiece, side: SongPieceSide) => SongPiece | undefined;
  withStartAt: (piece: SongPiece, seconds: number) => SongPiece;
  withEndAt: (piece: SongPiece, seconds: number) => SongPiece;
};

export const createSongPieces = (
  words: readonly SongWord[],
  lead: api.leadLoudness.get.Response | undefined,
): SongPieces | undefined => {
  const end = words.length - 1;
  if (end < 0) {
    return undefined;
  }
  const sungBetween = createSungCount(words, lead);

  const isEnough = (first: number, last: number) =>
    sungBetween(first, last) >= leastPieceSungSeconds;

  const isRest = (word: number) =>
    word === end ||
    words[word].endsLine ||
    words[word + 1].start - words[word].end >= restSeconds;

  const nearest = (seconds: number, side: 'start' | 'end') => {
    let best = 0;
    for (const [word, times] of words.entries()) {
      if (
        Math.abs(times[side] - seconds) < Math.abs(words[best][side] - seconds)
      ) {
        best = word;
      }
    }
    return best;
  };

  const cut = (first: number, last: number): SongPiece => {
    const { start } = words[first];
    const before = first > 0 ? words[first - 1].end : 0;
    const stop = words[last].end;
    const after = last < end ? words[last + 1].start : Infinity;
    return {
      first,
      last,
      fromSeconds: Math.min(
        start,
        Math.max(0, start - airSeconds, (before + start) / 2),
      ),
      toSeconds: Math.max(
        stop,
        Math.min(stop + airSeconds, (stop + after) / 2),
      ),
      sungSeconds: sungBetween(first, last),
    };
  };

  const growBack = (from: number, last: number) => {
    let first = from;
    while (first > 0 && !isEnough(first, last)) {
      first -= 1;
    }
    return first;
  };

  const growOn = (first: number, from: number) => {
    let last = from;
    while (last < end && !isEnough(first, last)) {
      last += 1;
    }
    return last;
  };

  const startingWith = (first: number) => {
    let last = growOn(first, first);
    while (!isRest(last)) {
      last += 1;
    }
    return cut(growBack(first, last), last);
  };

  const lineStart = (word: number) =>
    words.slice(0, word).findLastIndex((earlier) => earlier.endsLine) + 1;

  return {
    startingAt: (seconds) => startingWith(nearest(seconds, 'start')),
    startingWithLineAt: (seconds) => {
      const word = words.findIndex((next) => next.end > seconds);
      return startingWith(lineStart(word < 0 ? end : word));
    },
    beside: (piece, side) => {
      const start = lineStart(piece.first);
      if (side === 'before') {
        return start > 0 ? startingWith(lineStart(start - 1)) : undefined;
      }
      const lineEnd = words.findIndex(
        (word, index) => index >= piece.first && word.endsLine,
      );
      if (lineEnd < 0 || lineEnd === end) {
        return undefined;
      }
      const next = startingWith(lineEnd + 1);
      return next.first > piece.first ? next : undefined;
    },
    withStartAt: (piece, seconds) => {
      const { last } = piece;
      const first = growBack(Math.min(last, nearest(seconds, 'start')), last);
      return isEnough(first, last) ? cut(first, last) : piece;
    },
    withEndAt: (piece, seconds) => {
      const { first } = piece;
      const last = growOn(first, Math.max(first, nearest(seconds, 'end')));
      return isEnough(first, last) ? cut(first, last) : piece;
    },
  };
};
