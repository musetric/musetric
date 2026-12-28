import { runUpSeconds } from '../count/runUp.js';
import { type WaveCanvas } from '../waves/waveBars.js';
import { crossingSeconds, type ShownPiece } from './pieceMotion.js';

const figureOffset = 28;
const figureSize = 44;
const leastFigureOpacity = 0.6;
const dotRadius = 4;
const cursorWidth = 2;
const flashWidth = 22;
const flashOpacity = 0.45;

export type MarkColors = {
  figure: string;
  figureShadow: string;
  font: string;
  start: string;
};

export const drawFigure = (
  canvas: WaveCanvas,
  shown: ShownPiece,
  past: number,
  colors: MarkColors,
): void => {
  const { context, height } = canvas;
  const { view, count } = shown;
  const figure = Math.min(runUpSeconds, Math.ceil(-past));
  if (count <= 0 || figure <= 0) {
    return;
  }
  const begun = figure + past;
  context.save();
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.globalAlpha = count * Math.min(1, leastFigureOpacity + begun);
  context.fillStyle = colors.figure;
  context.font = `500 ${figureSize}px ${colors.font}`;
  context.shadowColor = colors.figureShadow;
  context.shadowBlur = 8;
  context.fillText(String(figure), view.startX + figureOffset, height / 2 + 2);
  context.restore();
};

export const drawStart = (
  canvas: WaveCanvas,
  shown: ShownPiece,
  colors: MarkColors,
): void => {
  const { context, height } = canvas;
  if (shown.start <= 0) {
    return;
  }
  const x = Math.round(shown.view.startX);
  context.globalAlpha = shown.start;
  context.fillStyle = colors.start;
  context.fillRect(x - 0.5, 0, 1, height);
  context.beginPath();
  context.arc(x, dotRadius, dotRadius, 0, 2 * Math.PI);
  context.fill();
  context.globalAlpha = 1;
};

export const drawFlash = (
  canvas: WaveCanvas,
  x: number,
  past: number,
  color: string,
): void => {
  const { context, height } = canvas;
  const share = past / crossingSeconds;
  if (share < 0 || share >= 1) {
    return;
  }
  const width = cursorWidth + flashWidth * share;
  context.globalAlpha = flashOpacity * (1 - share);
  context.fillStyle = color;
  context.fillRect(x - width / 2, 0, width, height);
  context.globalAlpha = 1;
};

export const drawCursor = (
  canvas: WaveCanvas,
  x: number,
  color: string,
): void => {
  const { context, height } = canvas;
  context.fillStyle = color;
  context.fillRect(x - cursorWidth / 2, 0, cursorWidth, height);
};
