import {
  type EngineState,
  getNoteShiftSemitones,
  type Place,
} from '@musetric/engine';
import { stackedLaneGap } from '@musetric/spectrogram';
import { engine } from '../../../engine/engine.js';
import { loopView } from '../loop/loopView.js';
import { getFrequencyYRatio } from '../spectrogram/SpectrogramNoteScale/noteMarker.js';
import { getMidiFrequency } from '../spectrogram/SpectrogramNoteScale/notePitch.js';

const sideMargin = 6;
const lineMargin = 10;
const edgeMargin = 2;
const namesHeight = 30;
const footHeight = 54;
const wholeLaneArrowTop = 48;
const turnMargin = 30;
const turnHeight = 26;
const lanesButtonEnd = 62;
const centsInSemitone = 100;

export type MarkFrame = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};

type MarkSides = Pick<MarkFrame, 'left' | 'right'>;

const getSides = (place: Place, width: number): MarkSides => {
  const { startFrame, frameCount } = loopView.getWindow();
  const toX = (seconds: number) =>
    ((seconds * engine.opened.sampleRate - startFrame) / frameCount) * width;
  return {
    left: toX(place.start) - sideMargin,
    right: toX(place.end) + sideMargin,
  };
};

const getCentsY = (state: EngineState, cents: number, height: number) => {
  const { minFrequency, maxFrequency } = engine.view.pitchAxis.read();
  const midi = cents / centsInSemitone + getNoteShiftSemitones(state);
  const ratio = getFrequencyYRatio(
    getMidiFrequency(midi),
    minFrequency,
    maxFrequency,
  );
  return (ratio ?? 0) * height;
};

export type MarkPoint = {
  x: number;
  y: number;
};

const getNotesArrow = (
  place: Place,
  frame: MarkFrame,
  lowest: number,
): MarkPoint => {
  if (place.kind === 'time') {
    return {
      x: place.lateSeconds > 0 ? frame.right : frame.left,
      y: Math.min(lowest, (frame.top + frame.bottom) / 2),
    };
  }
  const fromAbove = place.cents > 0 && frame.top > namesHeight;
  return {
    x: (frame.left + frame.right) / 2,
    y: fromAbove ? frame.top : Math.min(lowest, frame.bottom),
  };
};

export type PictureSize = {
  width: number;
  height: number;
};

export type MarkShape = {
  frames: MarkFrame[];
  arrow: MarkPoint;
};

const getNotesShape = (
  place: Place,
  state: EngineState,
  size: PictureSize,
): MarkShape => {
  const { width, height } = size;
  const highest = getCentsY(state, place.highCents, height) - lineMargin;
  const lowest = getCentsY(state, place.lowCents, height) + lineMargin;
  const frame = {
    ...getSides(place, width),
    top: Math.max(namesHeight, highest),
    bottom: Math.min(height - edgeMargin, lowest),
  };
  return {
    frames: frame.top < frame.bottom ? [frame] : [],
    arrow: getNotesArrow(place, frame, height - footHeight),
  };
};

const getSpectrumShape = (
  place: Place,
  state: EngineState,
  size: PictureSize,
): MarkShape => {
  const { width, height } = size;
  const sides = getSides(place, width);
  const middle = (sides.left + sides.right) / 2;
  if (state.expandedSpectrumLane !== 'none') {
    return {
      frames: [{ ...sides, top: namesHeight, bottom: height - edgeMargin }],
      arrow: { x: middle, y: wholeLaneArrowTop },
    };
  }
  const laneHeight = (height - stackedLaneGap) / 2;
  return {
    frames: [0, laneHeight + stackedLaneGap].map((laneTop) => ({
      ...sides,
      top: laneTop + namesHeight,
      bottom: laneTop + laneHeight - edgeMargin,
    })),
    arrow: { x: middle, y: height / 2 },
  };
};

export const getTurnPoint = (frame: MarkFrame, width: number): MarkPoint => {
  const above = frame.top - turnHeight;
  const { spectrogramView } = engine.store.get();
  const namesEnd = spectrogramView === 'spectrum' ? lanesButtonEnd : 0;
  return {
    x: Math.min(
      width - turnMargin,
      Math.max(namesEnd, frame.left) + turnMargin,
    ),
    y: above < namesHeight ? frame.top + sideMargin : above,
  };
};

export const getMarkShape = (place: Place, size: PictureSize): MarkShape => {
  const state = engine.store.get();
  return state.spectrogramView === 'notes'
    ? getNotesShape(place, state, size)
    : getSpectrumShape(place, state, size);
};
