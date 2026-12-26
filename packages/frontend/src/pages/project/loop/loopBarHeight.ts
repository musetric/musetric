import { oneLineScreen } from '../mix/rowLayout.js';

export const songLineHeight = 12;
export const laneHeight = 44;
export const lowPageLaneHeight = 32;

export const loopBarHeightSx = {
  height: songLineHeight + laneHeight,
  [oneLineScreen]: { height: songLineHeight + lowPageLaneHeight },
};
