import {
  isStartHeard,
  type PlayheadBounds,
  type PlayheadLoop,
  type PlayheadValue,
} from './playhead.js';

const maxExtrapolationSeconds = 0.25;

export const wrapLoop = (
  frameIndex: number,
  loop: PlayheadLoop | undefined,
) => {
  if (!loop || frameIndex < loop.toFrame) {
    return frameIndex;
  }
  const length = loop.toFrame - loop.fromFrame;
  return loop.fromFrame + ((frameIndex - loop.fromFrame) % length);
};

const isRolling = (value: PlayheadValue) =>
  value.rate !== 0 && value.outputOffset !== undefined;

const isWaiting = (value: PlayheadValue) =>
  value.outputOffset !== undefined && !isStartHeard(value);

const keepWithin = (outputFrame: number, bounds: PlayheadBounds | undefined) =>
  Math.max(
    bounds?.fromOutputFrame ?? Number.NEGATIVE_INFINITY,
    Math.min(bounds?.toOutputFrame ?? Number.POSITIVE_INFINITY, outputFrame),
  );

const readElapsed = (
  value: PlayheadValue,
  epochMs: number,
  sampleRate: number,
  bounds: PlayheadBounds | undefined,
) => {
  if (value.outputOffset === undefined || !isStartHeard(value)) {
    return 0;
  }
  const heardOutputFrame = keepWithin(
    (epochMs / 1000 + value.outputOffset) * sampleRate,
    bounds,
  );
  const limit = maxExtrapolationSeconds * sampleRate;
  return Math.max(
    -limit,
    Math.min(
      limit,
      Math.max(heardOutputFrame, value.startOutputFrame) - value.outputFrame,
    ),
  );
};

const roll = (
  value: PlayheadValue,
  epochMs: number,
  sampleRate: number,
  bounds: PlayheadBounds | undefined,
) =>
  Math.min(
    value.endFrame,
    value.frameIndex +
      readElapsed(value, epochMs, sampleRate, bounds) * value.rate,
  );

const placeInSong = (frameIndex: number, loop: PlayheadLoop | undefined) =>
  Math.round(Math.max(0, wrapLoop(frameIndex, loop)));

export const extrapolatePlayhead = (
  value: PlayheadValue,
  epochMs: number,
  sampleRate: number,
  bounds?: PlayheadBounds,
): number =>
  isRolling(value)
    ? placeInSong(roll(value, epochMs, sampleRate, bounds), value.loop)
    : value.frameIndex;

const correctionShare = 0.1;
const jumpSeconds = 0.2;

const loopLength = (loop: PlayheadLoop | undefined) =>
  loop ? loop.toFrame - loop.fromFrame : 0;

export const sameLoop = (
  left: PlayheadLoop | undefined,
  right: PlayheadLoop | undefined,
) => left?.fromFrame === right?.fromFrame && left?.toFrame === right?.toFrame;

const nearestTurn = (
  target: number,
  predicted: number,
  loop: PlayheadLoop | undefined,
) => {
  const length = loopLength(loop);
  if (length <= 0) {
    return target;
  }
  return target + Math.round((predicted - target) / length) * length;
};

type Shown = {
  frameIndex: number;
  epochMs: number;
  revision: number;
  loop?: PlayheadLoop;
};

export type PlayheadPresenter = {
  present: (
    value: PlayheadValue,
    epochMs: number,
    bounds?: PlayheadBounds,
  ) => number;
};

export const createPlayheadPresenter = (
  sampleRate: number,
): PlayheadPresenter => {
  let shown: Shown | undefined = undefined;

  const show = (value: PlayheadValue, epochMs: number, frameIndex: number) => {
    shown = {
      frameIndex,
      epochMs,
      revision: value.revision,
      loop: value.loop,
    };
    return placeInSong(frameIndex, value.loop);
  };

  return {
    present: (value, epochMs, bounds) => {
      if (!isRolling(value)) {
        return show(value, epochMs, value.frameIndex);
      }
      const target = roll(value, epochMs, sampleRate, bounds);
      if (
        !shown ||
        shown.revision !== value.revision ||
        !sameLoop(shown.loop, value.loop)
      ) {
        return show(value, epochMs, target);
      }
      const step =
        Math.max(
          0,
          readElapsed(value, epochMs, sampleRate, bounds) -
            readElapsed(value, shown.epochMs, sampleRate, bounds),
        ) * value.rate;
      const predicted = shown.frameIndex + step;
      const aligned = nearestTurn(target, predicted, value.loop);
      const error = aligned - predicted;
      if (Math.abs(error) > jumpSeconds * sampleRate) {
        return show(value, epochMs, target);
      }
      const endFrame = value.endFrame + (aligned - target);
      if (isWaiting(value)) {
        const walked =
          shown.frameIndex +
          ((epochMs - shown.epochMs) / 1000) * sampleRate * value.rate;
        return show(value, epochMs, Math.min(endFrame, aligned, walked));
      }
      const limit = correctionShare * step;
      const corrected = predicted + Math.max(-limit, Math.min(limit, error));
      return show(value, epochMs, Math.min(endFrame, corrected));
    },
  };
};
