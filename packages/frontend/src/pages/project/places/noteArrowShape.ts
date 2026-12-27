import {
  type EngineState,
  getNoteShiftSemitones,
  type NoteArrow,
  type VoiceStretch,
} from '@musetric/engine';
import { stackedLaneGap } from '@musetric/spectrogram';
import { engine } from '../../../engine/engine.js';
import { loopView } from '../loop/loopView.js';
import { getFrequencyYRatio } from '../spectrogram/SpectrogramNoteScale/noteMarker.js';
import { getMidiFrequency } from '../spectrogram/SpectrogramNoteScale/notePitch.js';

const centsInSemitone = 100;
const leastLength = 16;
const headLength = 8;
const headWidth = 7;
const colorReachSeconds = 0.15;

export type PictureSize = {
  width: number;
  height: number;
};

type Point = { x: number; y: number };

const getCentsY = (
  state: EngineState,
  cents: number,
  height: number,
): number => {
  const { minFrequency, maxFrequency } = engine.view.pitchAxis.read();
  const midi = cents / centsInSemitone + getNoteShiftSemitones(state);
  const ratio = getFrequencyYRatio(
    getMidiFrequency(midi),
    minFrequency,
    maxFrequency,
  );
  return (ratio ?? 0) * height;
};

const getVoiceLane = (state: EngineState, height: number) => {
  const stacked =
    state.spectrogramView === 'spectrum' &&
    state.expandedSpectrumLane === 'none';
  if (!stacked) {
    return { top: 0, height };
  }
  const laneHeight = (height - stackedLaneGap) / 2;
  return { top: laneHeight + stackedLaneGap, height: laneHeight };
};

const drawPath = (tail: Point, head: Point): string => {
  const length = Math.hypot(head.x - tail.x, head.y - tail.y) || 1;
  const x = (head.x - tail.x) / length;
  const y = (head.y - tail.y) / length;
  const drawn = Math.max(leastLength, length);
  const neck = { x: head.x - x * headLength, y: head.y - y * headLength };
  return [
    `M${head.x - x * drawn} ${head.y - y * drawn}L${head.x} ${head.y}`,
    `M${neck.x - y * headWidth} ${neck.y + x * headWidth}`,
    `L${head.x} ${head.y}`,
    `L${neck.x + y * headWidth} ${neck.y - x * headWidth}`,
  ].join('');
};

export type ArrowShape = {
  path: string;
  left: number;
};

export const getArrowShape = (
  arrow: NoteArrow,
  size: PictureSize,
): ArrowShape => {
  const state = engine.store.get();
  const { startFrame, frameCount } = loopView.getWindow();
  const lane = getVoiceLane(state, size.height);
  const toPoint = ({ seconds, cents }: NoteArrow['tail']): Point => ({
    x:
      ((seconds * engine.opened.sampleRate - startFrame) / frameCount) *
      size.width,
    y: lane.top + getCentsY(state, cents, lane.height),
  });
  const tail = toPoint(arrow.tail);
  const head = toPoint(arrow.head);
  return {
    path: drawPath(tail, head),
    left: Math.min(tail.x, head.x) - headWidth,
  };
};

export const isFar = (
  arrow: NoteArrow,
  stretches: readonly VoiceStretch[],
): boolean =>
  stretches.some(
    ({ start, end, closeness }) =>
      closeness === 'far' &&
      start < arrow.tail.seconds + colorReachSeconds &&
      end > arrow.tail.seconds - colorReachSeconds,
  );
