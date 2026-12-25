import { type api } from '@musetric/api';
import { type PieceSpan } from '../piece/pieceModel.js';
import { placeLaneWords } from './laneWords.js';

const columnStep = 2;
const columnWidth = 1.2;
const waveHeight = 1.1;
const leastPeak = 0.05;
const waveUnderWords = 0.26;
const waveAlone = 0.6;
const markWidth = 1.5;
const markShare = 0.2;
const mostWordsSeconds = 45;
const leftMargin = -90;

export type Lane = {
  subtitle: readonly api.subtitle.Segment[];
  peaks: Float32Array | undefined;
  duration: number;
  view: PieceSpan;
  piece: PieceSpan;
  font: string;
  wordless: boolean;
};

export type LaneCanvas = {
  context: CanvasRenderingContext2D;
  width: number;
  height: number;
};

const drawWave = (canvas: LaneCanvas, lane: Lane, peaks: Float32Array) => {
  const { context, width, height } = canvas;
  const { duration, view, piece, wordless } = lane;
  const strength = wordless ? waveAlone : waveUnderWords;
  const count = peaks.length / 2;
  const loudest = peaks.reduce(
    (peak, value) => Math.max(peak, Math.abs(value)),
    leastPeak,
  );
  for (let x = 0; x < width; x += columnStep) {
    const time =
      view.from + ((x + columnStep / 2) / width) * (view.to - view.from);
    if (time < 0 || time >= duration) {
      continue;
    }
    const index = Math.floor((time / duration) * count);
    const span = peaks[index * 2 + 1] - peaks[index * 2];
    const size = Math.max(1, (span / (2 * loudest)) * height * waveHeight);
    const inside = time >= piece.from && time <= piece.to;
    context.fillStyle = `rgba(255, 255, 255, ${inside ? strength : strength / 2})`;
    context.fillRect(x, (height - size) / 2, columnWidth, size);
  }
};

const drawWords = (canvas: LaneCanvas, lane: Lane) => {
  const { context, width, height } = canvas;
  const { subtitle, view, piece, font } = lane;
  context.font = font;
  context.textBaseline = 'middle';
  const words = placeLaneWords({
    subtitle,
    piece,
    width,
    getX: (seconds) => ((seconds - view.from) / (view.to - view.from)) * width,
    measure: (text) => context.measureText(text).width,
  });
  for (const { text, x, inside } of words) {
    if (x > leftMargin && x < width) {
      context.fillStyle = `rgba(255, 255, 255, ${inside ? 0.9 : 0.4})`;
      context.fillText(text, x, height / 2 + 0.5);
    }
  }
};

const drawLineStarts = (canvas: LaneCanvas, lane: Lane) => {
  const { context, width, height } = canvas;
  const { subtitle, view, piece } = lane;
  const markHeight = height * markShare;
  for (const { start } of subtitle) {
    const x = Math.round(((start - view.from) / (view.to - view.from)) * width);
    const inside = start >= piece.from && start <= piece.to;
    context.fillStyle = `rgba(255, 255, 255, ${inside ? 0.7 : 0.45})`;
    context.fillRect(x, 0, markWidth, markHeight);
    context.fillRect(x, height - markHeight, markWidth, markHeight);
  }
};

export const drawLane = (canvas: LaneCanvas, lane: Lane) => {
  const { context, width, height } = canvas;
  context.clearRect(0, 0, width, height);
  if (lane.peaks) {
    drawWave(canvas, lane, lane.peaks);
  }
  if (lane.wordless) {
    drawLineStarts(canvas, lane);
  } else if (lane.view.to - lane.view.from < mostWordsSeconds) {
    drawWords(canvas, lane);
  }
};
