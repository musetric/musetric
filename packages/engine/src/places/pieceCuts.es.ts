import { type SongSpan } from './coverage.es.js';
import { splitNotes } from './notes.es.js';
import { median, type StepSpan } from './pitch.es.js';

const leastRestSeconds = 0.2;
const leastBreakSeconds = 0.03;
const breakReachSeconds = 0.2;
const breakCents = 250;
const dipReachSeconds = 0.6;
const dipHoldSeconds = 0.12;
const dipSmoothSeconds = 0.02;
const dipDecibels = 8;
const noteStepCents = 80;
const togetherSeconds = 0.12;
const insideWordPrice = 1.5;

const signWeights = { rest: 4, dip: 3, word: 2, break: 1, step: 0.5 };

export type PieceSign = keyof typeof signWeights;

const strongestFirst = [
  'rest',
  'dip',
  'break',
  'step',
  'word',
] as const satisfies readonly PieceSign[];

const listGaps = (isGap: (step: number) => boolean, count: number) => {
  const gaps: StepSpan[] = [];
  let from: number | undefined = undefined;
  for (let step = 0; step <= count; step += 1) {
    if (step < count && isGap(step)) {
      from ??= step;
    } else if (from !== undefined) {
      gaps.push({ from, to: step });
      from = undefined;
    }
  }
  return gaps;
};

export type HeardStretch = SongSpan & {
  stepSeconds: number;
  pitch: Float32Array;
  level?: Float32Array;
  words: readonly SongSpan[];
};

const listRests = (stretch: HeardStretch): StepSpan[] => {
  const { pitch, stepSeconds } = stretch;
  return listGaps((step) => !pitch[step], pitch.length).filter(
    (gap) => (gap.to - gap.from) * stepSeconds >= leastRestSeconds,
  );
};

const listBreaks = (stretch: HeardStretch): StepSpan[] => {
  const { pitch, stepSeconds } = stretch;
  const reach = Math.round(breakReachSeconds / stepSeconds);
  const isBroken = (step: number) => {
    if (!pitch[step]) {
      return true;
    }
    const near = pitch
      .subarray(Math.max(0, step - reach), step + reach + 1)
      .filter(Boolean);
    return Math.abs(pitch[step] - median(Array.from(near))) > breakCents;
  };
  return listGaps(isBroken, pitch.length)
    .filter((gap) => (gap.to - gap.from) * stepSeconds >= leastBreakSeconds)
    .map((gap) => ({ from: gap.from, to: gap.from }));
};

const listDips = (stretch: HeardStretch): StepSpan[] => {
  const { level, stepSeconds } = stretch;
  if (!level) {
    return [];
  }
  const toSteps = (seconds: number) => Math.round(seconds / stepSeconds);
  const smooth = toSteps(dipSmoothSeconds);
  const decibels = level.map((_, step) => {
    const near = level.subarray(Math.max(0, step - smooth), step + smooth + 1);
    const power = near.reduce((sum, value) => sum + value * value, 0);
    return 10 * Math.log10(power / near.length + Number.EPSILON);
  });
  const hold = toSteps(dipHoldSeconds);
  const reach = toSteps(dipReachSeconds);
  const dips: StepSpan[] = [];
  for (let step = 1; step < decibels.length - 1; step += 1) {
    const near = decibels.subarray(Math.max(0, step - hold), step + hold + 1);
    const before = decibels.subarray(Math.max(0, step - reach), step);
    const after = decibels.subarray(step + 1, step + 1 + reach);
    const lower = Math.min(Math.max(...before), Math.max(...after));
    if (
      decibels[step] <= Math.min(...near) &&
      lower - decibels[step] >= dipDecibels
    ) {
      dips.push({ from: step, to: step });
    }
  }
  return dips;
};

const listNoteSteps = (stretch: HeardStretch): StepSpan[] => {
  const { pitch, stepSeconds } = stretch;
  const readCents = (note: StepSpan) =>
    median(Array.from(pitch.subarray(note.from, note.to).filter(Boolean)));
  const notes = splitNotes(pitch, stepSeconds);
  return notes.slice(1).flatMap((note, index) => {
    const before = notes[index];
    const stepped =
      (note.from - before.to) * stepSeconds < leastRestSeconds &&
      Math.abs(readCents(note) - readCents(before)) >= noteStepCents;
    const middle = Math.round((before.to + note.from) / 2);
    return stepped ? [{ from: middle, to: middle }] : [];
  });
};

export type PieceCut = SongSpan & {
  signs: readonly PieceSign[];
  weight: number;
};

const weighCut = (
  span: SongSpan,
  signs: readonly PieceSign[],
  words: readonly SongSpan[],
): PieceCut => {
  const insideWord = words.some(
    (word) =>
      span.start - word.start > togetherSeconds &&
      word.end - span.end > togetherSeconds,
  );
  return {
    ...span,
    signs,
    weight:
      signs.reduce((sum, sign) => sum + signWeights[sign], 0) -
      (insideWord ? insideWordPrice : 0),
  };
};

export const listPieceCuts = (stretch: HeardStretch): PieceCut[] => {
  const { start, end, stepSeconds, words } = stretch;
  const toSpans = (gaps: readonly StepSpan[]): SongSpan[] =>
    gaps.map((gap) => ({
      start: start + gap.from * stepSeconds,
      end: start + gap.to * stepSeconds,
    }));
  const spans: Record<PieceSign, SongSpan[]> = {
    rest: toSpans(listRests(stretch)),
    dip: toSpans(listDips(stretch)),
    break: toSpans(listBreaks(stretch)),
    step: toSpans(listNoteSteps(stretch)),
    word: words
      .filter((word) => word.start > start && word.start < end)
      .map((word) => ({ start: word.start, end: word.start })),
  };
  const found: { span: SongSpan; signs: PieceSign[] }[] = [];
  for (const sign of strongestFirst) {
    for (const span of spans[sign]) {
      const same = found.find(
        (cut) =>
          span.start <= cut.span.end + togetherSeconds &&
          span.end >= cut.span.start - togetherSeconds,
      );
      if (!same) {
        found.push({ span, signs: [sign] });
      } else if (!same.signs.includes(sign)) {
        same.signs.push(sign);
      }
    }
  }
  return found.map((cut) => weighCut(cut.span, cut.signs, words));
};
