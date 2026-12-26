import { clampShare, mix } from './picture/motion.js';

const slowShare = 0.25;
const slowPixelsPerSecond = 40;
const fullPixelsPerSecond = 140;
const speedMemoryMs = 40;
const catchUpShare = 0.5;
const startPixels = 3;
const stopPixels = 12;
const usualMoveMs = 16;

export type Handled = {
  value: number;
  mark?: number;
};

export type SlowFingerOptions = {
  min: number;
  max: number;
  unitsPerPixel: number;
  onMark: boolean;
  readHandled: () => Handled | undefined;
};

export type SlowFinger = {
  move: (pixels: number, timeMs: number) => number | undefined;
};

export const createSlowFinger = (options: SlowFingerOptions): SlowFinger => {
  const { min, max, unitsPerPixel, onMark, readHandled } = options;
  let value: number | undefined = undefined;
  let resting = onMark ? stopPixels : 0;
  let at = 0;
  let behind = 0;
  let movedAt: number | undefined = undefined;
  let speed = 0;

  const step = (by: number, quick: number) => {
    const slowed = by * mix(slowShare, 1, quick);
    const reach = Math.abs(by) * quick * catchUpShare;
    const left = behind + by - slowed;
    return slowed + Math.max(-reach, Math.min(reach, left));
  };

  return {
    move: (pixels, timeMs) => {
      const handled = readHandled();
      if (!handled || (value === undefined && Math.abs(pixels) < startPixels)) {
        return undefined;
      }
      const movedPixels = Math.abs(pixels - at);
      const by = (pixels - at) * unitsPerPixel;
      const passedMs = Math.max(1, timeMs - (movedAt ?? timeMs - usualMoveMs));
      at = pixels;
      movedAt = timeMs;
      const { value: standing, mark } = handled;
      if (value === undefined) {
        behind = by;
        resting -= movedPixels;
        value = standing;
        return value;
      }
      const from = Math.round(value) === standing ? value : standing;
      const pixelsPerSecond = (movedPixels / passedMs) * 1000;
      speed +=
        (pixelsPerSecond - speed) * (1 - Math.exp(-passedMs / speedMemoryMs));
      if (resting > 0) {
        behind += by;
        resting -= movedPixels;
        value = from;
        return undefined;
      }
      const quick = clampShare(
        (speed - slowPixelsPerSecond) /
          (fullPixelsPerSecond - slowPixelsPerSecond),
      );
      const next = Math.max(min, Math.min(max, from + step(by, quick)));
      const crosses =
        mark !== undefined &&
        from !== mark &&
        (from - mark) * (next - mark) <= 0;
      value = crosses ? mark : next;
      behind += by - (value - from);
      resting = crosses ? stopPixels : 0;
      return value;
    },
  };
};
