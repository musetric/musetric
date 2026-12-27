import {
  drawWaveBars,
  mixWaveColors,
  toCssColor,
  type WaveBar,
  waveBarStep,
  type WaveCanvas,
  type WaveColor,
  waveColors,
} from '../../waves/waveBars.js';
import { clickWave } from './clickWave.js';
import { clampShare, mix } from './motion.js';
import { type TimingPicture } from './timingStory.js';

export const namesWidth = 92;
export const timingBox = { width: 320, height: 200, axis: 118 };
export const numberSize = 17;

const { axis } = timingBox;
const pixelsPerSecond = 420;
const tallest = 62;
const lineGap = 0.8;
const landing = 0.07;
const edge = 8;
const edgeSoftness = 7;
const waveWidth = clickWave.length * waveBarStep;
const edgeFade = 28;
const edgeFadeOverflow = 12;
const numberMiddle = 21;
const numberBaseline = 27;
const leastNumberX = 46;
const leastNumberPixels = 15;
const leastStandingX = 4;
const roomBesideStanding = 60;
const leastFlash = 0.01;
const white: WaveColor = [255, 255, 255];

const getScale = (width: number, height: number): number =>
  Math.min((width - namesWidth) / timingBox.width, height / timingBox.height);

export type TimingSpace = {
  scale: number;
  width: number;
  room: number;
};

export const getTimingSpace = (
  size: Pick<WaveCanvas, 'width' | 'height'>,
  fitting: number,
): TimingSpace => {
  const { width, height } = size;
  const scale = getScale(width, height);
  return {
    scale,
    width: width / scale,
    room: mix(width - namesWidth, width, fitting) / scale,
  };
};

export const getSecondsPerPixel = (canvas: HTMLCanvasElement): number =>
  1 / (getScale(canvas.clientWidth, canvas.clientHeight) * pixelsPerSecond);

export const getRestingStart = (
  space: TimingSpace,
  gapSeconds: number,
): number => {
  const { width, room } = space;
  const wide = Math.abs(gapSeconds) * pixelsPerSecond;
  const middle = Math.min(
    (width - waveWidth - wide) / 2,
    room - waveWidth - wide,
  );
  const left =
    edge + edgeSoftness * Math.log1p(Math.exp((middle - edge) / edgeSoftness));
  return gapSeconds < 0 ? left + wide : left;
};

export const canStandAt = (
  space: TimingSpace,
  start: number,
  gapSeconds: number,
): boolean => {
  const other = start + gapSeconds * pixelsPerSecond;
  return (
    Math.min(start, other) >= leastStandingX &&
    start + waveWidth <= space.width - roomBesideStanding &&
    other + waveWidth <= space.room
  );
};

export type NumberPlace = { x: number; y: number };

export const getNumberPlace = (
  space: TimingSpace,
  start: number,
  gapSeconds: number,
): NumberPlace => ({
  x: Math.min(
    space.width - leastNumberX,
    Math.max(leastNumberX, start + (gapSeconds * pixelsPerSecond) / 2 + 1),
  ),
  y: numberMiddle,
});

const above = (level: number, tall: number) => ({
  top: axis - lineGap - level * tall,
  bottom: axis - lineGap,
});

const below = (level: number, tall: number) => ({
  top: axis + lineGap,
  bottom: axis + lineGap + level * tall,
});

export type FlashAt = (click: number, place: number) => number;

export type TimingFlashes = { above: FlashAt; below: FlashAt };

export type TimingTexts = {
  number: string;
  fontFamily: string;
  lineColor: string;
};

export type TimingDrawing = {
  picture: TimingPicture;
  start: number;
  texts: TimingTexts;
  flashes?: TimingFlashes;
};

const createSeenAt = (drawing: TimingDrawing, room: number) => {
  const { start, picture } = drawing;
  const wide = picture.gapSeconds * pixelsPerSecond;
  const cutRight = clampShare(
    (start + waveWidth + Math.max(0, wide) - room) / edgeFadeOverflow,
  );
  const cutLeft = clampShare(-(start + Math.min(0, wide)) / edgeFadeOverflow);
  return (x: number) =>
    mix(1, clampShare((room - x) / edgeFade), cutRight) *
    mix(1, clampShare(x / edgeFade), cutLeft);
};

const drawClicks = (
  context: CanvasRenderingContext2D,
  drawing: TimingDrawing,
  room: number,
) => {
  const { start, flashes } = drawing;
  const { bars, gapSeconds, fitting, landed } = drawing.picture;
  const tall = tallest * (1 + landing * landed);
  const seenAt = createSeenAt(drawing, room);
  const placed = clickWave.map((bar, index) => {
    const { light, grown, lateSeconds = gapSeconds } = bars[index];
    const x = start + (index + 0.5) * waveBarStep;
    const lateX = x + lateSeconds * pixelsPerSecond;
    return { ...bar, light, grown, x, lateX };
  });
  const isCovered = (bar: (typeof placed)[number]) => {
    const next = placed.find((other) => other.click > bar.click);
    return next !== undefined && next.grown > 0.5 && bar.lateX > next.lateX - 1;
  };
  const played = placed.map((bar) => ({
    x: bar.x,
    ...above(bar.level, tall),
    opacity: bar.light * seenAt(bar.x),
  }));
  const late = placed
    .filter((bar) => bar.grown > 0 && !isCovered(bar))
    .map((bar) => ({
      ...bar,
      shape: { x: bar.lateX, ...below(bar.level * bar.grown, tall) },
    }));
  const heard = late.map((bar) => ({
    ...bar.shape,
    opacity: clampShare(bar.grown * 3) * seenAt(bar.lateX),
  }));
  const { singer, voice, fitting: green } = waveColors;
  drawWaveBars(context, played, mixWaveColors(singer, green, fitting));
  drawWaveBars(context, heard, mixWaveColors(voice, green, fitting));
  if (!flashes) {
    return;
  }
  const lit: (WaveBar & { opacity: number })[] = [
    ...placed.map((bar) => ({
      x: bar.x,
      ...above(bar.level, tall),
      opacity: flashes.above(bar.click, bar.place) * seenAt(bar.x),
    })),
    ...late.map((bar) => ({
      ...bar.shape,
      opacity: flashes.below(bar.click, bar.place) * seenAt(bar.lateX),
    })),
  ];
  drawWaveBars(
    context,
    lit.filter((bar) => bar.opacity > leastFlash),
    white,
  );
};

const drawRuler = (
  context: CanvasRenderingContext2D,
  from: number,
  to: number,
) => {
  context.strokeStyle = toCssColor(white);
  context.lineWidth = 1.5;
  context.lineCap = 'round';
  context.beginPath();
  for (const x of [from, to]) {
    context.moveTo(x, 39);
    context.lineTo(x, 47);
  }
  context.moveTo(from, 43);
  context.lineTo(to, 43);
  context.stroke();
};

const drawLine = (
  context: CanvasRenderingContext2D,
  drawing: TimingDrawing,
  width: number,
) => {
  const lineWidth = 1.5;
  context.globalAlpha = 1;
  context.fillStyle = drawing.texts.lineColor;
  context.fillRect(0, axis - lineWidth / 2, width, lineWidth);
  context.globalAlpha = 0.75 * (1 - drawing.picture.fitting);
  context.fillStyle = toCssColor(waveColors.voice);
  context.fillRect(0, axis - lineWidth / 2, width, lineWidth);
};

export const drawTiming = (
  canvas: WaveCanvas,
  drawing: TimingDrawing,
): void => {
  const { context } = canvas;
  const { picture, start, texts } = drawing;
  const { fitting, gapSeconds, ruler, number } = picture;
  const space = getTimingSpace(canvas, fitting);
  const { scale, width, room } = space;
  context.scale(scale, scale);
  drawLine(context, drawing, width);
  context.globalAlpha = 1;
  drawClicks(context, drawing, room);
  const long = gapSeconds * pixelsPerSecond;
  context.globalAlpha = ruler * clampShare(Math.abs(long) / 4);
  drawRuler(context, start + 1, start + 1 + long);
  context.globalAlpha = number;
  context.font = `500 ${Math.max(numberSize, leastNumberPixels / scale)}px ${texts.fontFamily}`;
  context.textAlign = 'center';
  context.fillStyle = toCssColor(white);
  context.fillText(
    texts.number,
    getNumberPlace(space, start, gapSeconds).x,
    numberBaseline,
  );
  context.globalAlpha = 1;
};
