import { type TranscriptionSegment, type TranscriptionWord } from './types.js';

const uppercaseSplitMinLineDuration = 1.2;
const softPunctSplitMinWords = 6;
const heldPunctSplitMinWords = 4;
const heldPunctRestMinWords = 3;
const heldWordSeconds = 0.5;
const longestLineSeconds = 8;
const shortestPartWords = 2;

const startsWithUpper = (text: string): boolean => {
  for (const ch of text) {
    if (/\p{L}/u.test(ch)) {
      return ch === ch.toUpperCase() && ch !== ch.toLowerCase();
    }
  }
  return false;
};

const endsWithStrongPunct = (text: string): boolean =>
  text.endsWith('.') || text.endsWith('!') || text.endsWith('?');

const endsWithSoftPunct = (text: string): boolean =>
  text.endsWith(',') || text.endsWith(';') || text.endsWith(':');

const joinWords = (words: TranscriptionWord[]): string =>
  words
    .map((word) => word.text)
    .filter(Boolean)
    .join(' ');

const normalizeWords = (
  words: TranscriptionWord[] | undefined,
): TranscriptionWord[] => {
  const normalized: TranscriptionWord[] = [];
  for (const word of words ?? []) {
    const text = word.text.trim();
    if (!text) {
      continue;
    }
    normalized.push({ text, start: word.start, end: word.end });
  }
  return normalized;
};

const splitWordsOnCapitalization = (
  words: TranscriptionWord[],
): TranscriptionWord[][] => {
  const lines: TranscriptionWord[][] = [];
  let current: TranscriptionWord[] = [];
  let lineStart = 0;
  for (const word of words) {
    const { text } = word;
    if (!text) {
      continue;
    }
    if (current.length === 0) {
      current = [word];
      lineStart = word.start;
      continue;
    }
    const prevWord = current[current.length - 1];
    const prevText = prevWord.text;
    const lineDuration = Math.max(0, prevWord.end - lineStart);
    if (
      endsWithStrongPunct(prevText) ||
      (endsWithSoftPunct(prevText) &&
        current.length >= softPunctSplitMinWords) ||
      (startsWithUpper(text) &&
        !startsWithUpper(prevText) &&
        lineDuration >= uppercaseSplitMinLineDuration)
    ) {
      lines.push(current);
      current = [word];
      lineStart = word.start;
      continue;
    }
    current.push(word);
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
};

const splitAtHeldPunct = (line: TranscriptionWord[]): TranscriptionWord[][] => {
  const cut = line.findIndex((word, index) => {
    if (
      index < heldPunctSplitMinWords ||
      line.length - index < heldPunctRestMinWords
    ) {
      return false;
    }
    const last = line[index - 1];
    return (
      endsWithSoftPunct(last.text) && word.start - last.start >= heldWordSeconds
    );
  });
  return cut < 0
    ? [line]
    : [line.slice(0, cut), ...splitAtHeldPunct(line.slice(cut))];
};

const holdAndRest = (
  word: TranscriptionWord,
  next: TranscriptionWord,
): number => next.start - word.start + (next.start - word.end);

const splitLongLine = (line: TranscriptionWord[]): TranscriptionWord[][] => {
  const seconds = line[line.length - 1].end - line[0].start;
  const lastCut = line.length - shortestPartWords;
  if (seconds <= longestLineSeconds || lastCut < shortestPartWords) {
    return [line];
  }
  let bestCut = shortestPartWords;
  let bestWeight = -Infinity;
  for (let cut = shortestPartWords; cut <= lastCut; cut++) {
    const shorterPart = Math.min(cut, line.length - cut);
    const weight = holdAndRest(line[cut - 1], line[cut]) * shorterPart;
    if (weight > bestWeight) {
      bestCut = cut;
      bestWeight = weight;
    }
  }
  return [line.slice(0, bestCut), line.slice(bestCut)].flatMap(splitLongLine);
};

const lineToSegment = (
  lineWords: TranscriptionWord[],
): TranscriptionSegment => ({
  start: lineWords[0].start,
  end: lineWords[lineWords.length - 1].end,
  text: joinWords(lineWords),
  words: lineWords,
});

const splitSegment = (
  segment: TranscriptionSegment,
): TranscriptionSegment[] => {
  const text = segment.text.trim();
  if (!text) {
    return [];
  }
  const normalizedWords = normalizeWords(segment.words);
  if (normalizedWords.length > 0) {
    const splitLines = splitWordsOnCapitalization(normalizedWords)
      .flatMap(splitAtHeldPunct)
      .flatMap(splitLongLine);
    if (splitLines.length > 1) {
      return splitLines.map(lineToSegment);
    }
  }
  return [
    {
      start: segment.start,
      end: segment.end,
      text,
      ...(normalizedWords.length > 0 ? { words: normalizedWords } : {}),
    },
  ];
};

export const splitSegmentsByLyrics = (
  segments: TranscriptionSegment[],
): TranscriptionSegment[] => segments.flatMap(splitSegment);
