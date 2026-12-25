import { type api } from '@musetric/api';
import { readSungBlocks } from './lead.js';

export const leastPieceSungSeconds = 8;
const mostPieceSeconds = 30;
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

export type SongPieces = {
  startingWithLineAt: (seconds: number) => SongPiece;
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

  const lineStart = (word: number) =>
    words.slice(0, word).findLastIndex((earlier) => earlier.endsLine) + 1;

  const lineEnd = (word: number) => {
    const found = words.findIndex(
      (next, index) => index >= word && next.endsLine,
    );
    return found < 0 ? end : found;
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

  const findLast = (first: number) => {
    let last = first;
    while (last < end && !isEnough(first, last)) {
      last += 1;
    }
    const whole = lineEnd(last);
    if (words[whole].end - words[first].start <= mostPieceSeconds) {
      return whole;
    }
    while (!isRest(last)) {
      last += 1;
    }
    return last;
  };

  return {
    startingWithLineAt: (seconds) => {
      const word = words.findIndex((next) => next.end > seconds);
      let first = lineStart(word < 0 ? end : word);
      const last = findLast(first);
      while (first > 0 && !isEnough(first, last)) {
        first = lineStart(first - 1);
      }
      return cut(first, last);
    },
  };
};
