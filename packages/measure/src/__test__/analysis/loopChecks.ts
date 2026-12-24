import { type GestureCheck } from './gestureChecks.js';

export const opensLoopAtStart: GestureCheck = (result) => {
  const { after, seeks } = result.run;
  const { range } = after;
  if (!range) {
    return 'no loop was opened';
  }
  return seeks.some((seek) => seek.frameIndex === range.fromFrame)
    ? undefined
    : "the song was not set to the loop's start";
};

export const staysInLoop: GestureCheck = (result) => {
  const { before, frames } = result.run;
  const { range } = before;
  if (!range) {
    return 'no loop is open';
  }
  const outside = frames.filter(
    (frame) =>
      frame.frameIndex < range.fromFrame || frame.frameIndex > range.toFrame,
  ).length;
  return outside === 0 ? undefined : `${outside} frames outside the loop`;
};

const leastEdgeMoveSeconds = 0.1;

export const movesLoopStart: GestureCheck = (result) => {
  const { before, after, sampleRate } = result.run;
  if (!before.range || !after.range) {
    return 'no loop is open';
  }
  const moved = (after.range.fromFrame - before.range.fromFrame) / sampleRate;
  if (moved < leastEdgeMoveSeconds) {
    return `the loop's start moved by ${moved.toFixed(3)} s`;
  }
  return after.range.toFrame === before.range.toFrame
    ? undefined
    : "the loop's end moved too";
};

const leastLoopSeconds = 1;

export const keepsLeastLoop: GestureCheck = (result) => {
  const { after, sampleRate } = result.run;
  const { range } = after;
  const seconds = range ? (range.toFrame - range.fromFrame) / sampleRate : 0;
  return Math.abs(seconds - leastLoopSeconds) < 0.001
    ? undefined
    : `the loop is ${seconds.toFixed(3)} s long instead of ${leastLoopSeconds} s`;
};
