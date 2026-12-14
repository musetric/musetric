export type PlayheadLoop = {
  fromFrame: number;
  toFrame: number;
};

export type PlayheadValue = {
  frameIndex: number;
  revision: number;
  outputFrame: number;
  startOutputFrame: number;
  rate: number;
  outputOffset?: number;
  endFrame: number;
  loop?: PlayheadLoop;
};

export type PlayheadBounds = {
  fromOutputFrame?: number;
  toOutputFrame?: number;
};

export const isStartHeard = (value: PlayheadValue) =>
  value.outputFrame > value.startOutputFrame;

export const createHeldPlayheadValue = (
  frameIndex: number,
  revision: number,
): PlayheadValue => ({
  frameIndex,
  revision,
  outputFrame: 0,
  startOutputFrame: 0,
  rate: 0,
  endFrame: Number.POSITIVE_INFINITY,
});
