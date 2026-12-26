import { type StepSpan } from './pitch.es.js';

const smoothSeconds = 0.09;
const smoothCents = 300;
const holdCents = 45;
const leastNoteSeconds = 0.08;
const leastJudgedSeconds = 0.15;
const edgeShare = 0.2;
const longestEdgeSeconds = 0.08;

const smooth = (line: Float32Array, stepSeconds: number): Float32Array => {
  const reach = Math.round(smoothSeconds / stepSeconds);
  return line.map((cents, step) => {
    if (!cents) {
      return 0;
    }
    let sum = 0;
    let count = 0;
    const last = Math.min(line.length - 1, step + reach);
    for (let near = Math.max(0, step - reach); near <= last; near += 1) {
      if (line[near] && Math.abs(line[near] - cents) < smoothCents) {
        sum += line[near];
        count += 1;
      }
    }
    return sum / count;
  });
};

export const splitNotes = (
  line: Float32Array,
  stepSeconds: number,
): StepSpan[] => {
  const notes: StepSpan[] = [];
  let from = 0;
  let mean = 0;
  const close = (to: number) => {
    if (mean && (to - from) * stepSeconds >= leastNoteSeconds) {
      notes.push({ from, to });
    }
    mean = 0;
  };
  smooth(line, stepSeconds).forEach((cents, step) => {
    if (!cents || (mean && Math.abs(cents - mean) > holdCents)) {
      close(step);
    }
    if (cents && !mean) {
      from = step;
      mean = cents;
    }
    if (cents) {
      mean += (cents - mean) / (step + 1 - from);
    }
  });
  close(line.length);
  return notes;
};

const getSeconds = (note: StepSpan, stepSeconds: number): number =>
  (note.to - note.from) * stepSeconds;

export const isLongEnough = (note: StepSpan, stepSeconds: number): boolean =>
  getSeconds(note, stepSeconds) >= leastJudgedSeconds;

export const getHeldSpan = (note: StepSpan, stepSeconds: number): StepSpan => {
  const seconds = getSeconds(note, stepSeconds);
  const edge = Math.round(
    Math.min(longestEdgeSeconds, seconds * edgeShare) / stepSeconds,
  );
  return { from: note.from + edge, to: note.to - edge };
};
