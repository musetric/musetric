import { getSpanSize, type PitchSpan, type SongStretch } from './course.js';
import { createSpanWindow, type LineBins } from './spanWindow.js';

export const planStepSeconds = 0.05;

const farthest = { back: 0.5, ahead: 2.4 };
const nearer = [1.7, 1.1, 0.7, 0.4].map((ahead) => ({ back: 0.15, ahead }));

export type PitchNeedsOptions = {
  line: LineBins;
  stretch: SongStretch;
  size: number;
  nearestFirst: boolean;
};

export type PitchNeed = PitchSpan | undefined;

export const getPitchNeeds = (options: PitchNeedsOptions): PitchNeed[] => {
  const { line, stretch, size, nearestFirst } = options;
  const reaches = nearestFirst ? [farthest, ...nearer] : [farthest];
  const windows = reaches.map((reach) => ({
    ...reach,
    read: createSpanWindow(line),
  }));
  const count = Math.ceil((stretch.to - stretch.from) / planStepSeconds) + 1;

  return Array.from({ length: count }, (_, step) => {
    const seconds = stretch.from + step * planStepSeconds;
    let need: PitchNeed = undefined;
    for (const { back, ahead, read } of windows) {
      need =
        read(
          Math.max(stretch.from, seconds - back),
          Math.min(stretch.to, seconds + ahead),
        ) ?? need;
      if (!need || getSpanSize(need) + 1 <= size) {
        return need;
      }
    }
    return need;
  });
};
