import { pitchStepSeconds } from '../pitchLine.js';
import { type PitchSpan } from './course.js';

const centsInSemitone = 100;
const trimmedShare = 0.02;

export type LineBins = {
  bins: Int16Array;
  count: number;
  lowestCents: number;
};

export const toLineBins = (line: readonly number[]): LineBins => {
  let lowest = Infinity;
  let highest = -Infinity;
  for (const cents of line) {
    if (cents > 0) {
      lowest = Math.min(lowest, Math.round(cents));
      highest = Math.max(highest, Math.round(cents));
    }
  }
  return {
    bins: Int16Array.from(line, (cents) =>
      cents > 0 ? Math.round(cents) - lowest : -1,
    ),
    count: Math.max(0, highest - lowest + 1),
    lowestCents: lowest,
  };
};

type SpanEnd = {
  count: (bin: number, by: 1 | -1) => void;
  find: (skipped: number) => number;
};

const createSpanEnd = (
  held: Uint32Array,
  startBin: number,
  inward: 1 | -1,
): SpanEnd => {
  let end = startBin;
  let passed = 0;
  return {
    count: (bin, by) => {
      if ((end - bin) * inward > 0) passed += by;
    },
    find: (skipped) => {
      while (passed > skipped) {
        end -= inward;
        passed -= held[end];
      }
      while (passed + held[end] <= skipped) {
        passed += held[end];
        end += inward;
      }
      return end;
    },
  };
};

export type SpanWindow = (
  fromSeconds: number,
  toSeconds: number,
) => PitchSpan | undefined;

export const createSpanWindow = (
  line: LineBins,
  trimmed = trimmedShare,
): SpanWindow => {
  const { bins, count, lowestCents } = line;
  const held = new Uint32Array(count);
  const low = createSpanEnd(held, 0, 1);
  const high = createSpanEnd(held, count - 1, -1);
  let sung = 0;
  let first = 0;
  let end = 0;

  const add = (step: number, by: 1 | -1) => {
    const bin = bins[step];
    if (bin < 0) return;
    held[bin] += by;
    sung += by;
    low.count(bin, by);
    high.count(bin, by);
  };
  const toSemitones = (bin: number) => (lowestCents + bin) / centsInSemitone;

  return (fromSeconds, toSeconds) => {
    const from = Math.max(0, Math.round(fromSeconds / pitchStepSeconds));
    const to = Math.min(bins.length, Math.round(toSeconds / pitchStepSeconds));
    for (; first < Math.min(from, end); first += 1) add(first, -1);
    if (first === end) {
      first = Math.max(first, from);
      end = first;
    }
    for (; end < to; end += 1) add(end, 1);
    if (sung === 0) {
      return undefined;
    }
    const skipped = Math.floor((sung - 1) * trimmed);
    return {
      low: toSemitones(low.find(skipped)),
      high: toSemitones(high.find(skipped)),
    };
  };
};

const leastTrimmedShare = 0.0025;

export const getPitchSpan = (
  line: LineBins,
  fromSeconds: number,
  toSeconds: number,
): PitchSpan | undefined =>
  createSpanWindow(line, leastTrimmedShare)(fromSeconds, toSeconds);
