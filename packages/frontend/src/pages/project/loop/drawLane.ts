import { type api } from '@musetric/api';
import { type VoiceCloseness } from '@musetric/engine';
import { type PieceSpan } from '../piece/pieceModel.js';
import { placeLaneWords } from './laneWords.js';
import { type VoiceBars } from './voiceBars.js';

const columnStep = 2;
const columnWidth = 1.2;
const waveHeight = 1.1;
const leastPeak = 0.05;
const waveUnderWords = 0.26;
const waveAlone = 0.6;
const colorUnderWords = 0.6;
const colorAlone = 0.95;
const markWidth = 1.5;
const markShare = 0.2;
const mostWordsSeconds = 45;
const leftMargin = -90;

export type LaneInk = Record<VoiceCloseness, string>;

export type Lane = {
  subtitle: readonly api.subtitle.Segment[];
  peaks: Float32Array | undefined;
  voice: VoiceBars | undefined;
  ink: LaneInk;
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

type LaneBar = {
  share: number;
  closeness?: VoiceCloseness;
};

type ReadBar = (from: number, to: number) => LaneBar;

const createSingerBars = (lane: Lane): ReadBar => {
  const { peaks = new Float32Array(), duration } = lane;
  const count = peaks.length / 2;
  const loudest = peaks.reduce(
    (peak, value) => Math.max(peak, Math.abs(value)),
    leastPeak,
  );
  return (from, to) => {
    const index = Math.floor(((from + to) / 2 / duration) * count);
    const span = peaks[index * 2 + 1] - peaks[index * 2];
    return { share: span / (2 * loudest) };
  };
};

const createBars = (lane: Lane): ReadBar => {
  const { voice } = lane;
  const readSinger = createSingerBars(lane);
  return (from, to) => {
    if (!voice || from >= voice.sungTo) {
      return readSinger(from, to);
    }
    const { peak, closeness } = voice.read(from, to);
    return { share: peak / voice.loudest, closeness };
  };
};

const drawWave = (canvas: LaneCanvas, lane: Lane) => {
  const { context, width, height } = canvas;
  const { duration, view, piece, wordless, ink } = lane;
  const plain = wordless ? waveAlone : waveUnderWords;
  const colored = wordless ? colorAlone : colorUnderWords;
  const seconds = (view.to - view.from) / width;
  const readBar = createBars(lane);
  for (let x = 0; x < width; x += columnStep) {
    const from = view.from + x * seconds;
    const time = from + (columnStep / 2) * seconds;
    if (time < 0 || time >= duration) {
      continue;
    }
    const { share, closeness } = readBar(from, from + columnStep * seconds);
    const size = Math.max(1, share * height * waveHeight);
    const inside = time >= piece.from && time <= piece.to;
    context.globalAlpha = (closeness ? colored : plain) * (inside ? 1 : 0.5);
    context.fillStyle = closeness ? ink[closeness] : 'white';
    context.fillRect(x, (height - size) / 2, columnWidth, size);
  }
  context.globalAlpha = 1;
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
  if (lane.peaks ?? lane.voice) {
    drawWave(canvas, lane);
  }
  if (lane.wordless) {
    drawLineStarts(canvas, lane);
  } else if (lane.view.to - lane.view.from < mostWordsSeconds) {
    drawWords(canvas, lane);
  }
};
