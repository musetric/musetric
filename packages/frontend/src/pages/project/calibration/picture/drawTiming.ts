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

const timingBox = { width: 320, height: 200 };
const pixelsPerSecond = 420;

const axis = 118;
const tallest = 62;
const lineGap = 0.8;
const landing = 0.07;
const edge = 8;
const edgeSoftness = 7;
const waveWidth = clickWave.length * waveBarStep;
const figureSpace = 150;
const figureFade = 70;
const edgeFade = 28;
const edgeFadeOverflow = 12;
const numberBaseline = 27;
const leastNumberX = 46;
const numberSize = { usual: 17, leastPixels: 15 };
const nameSize = { usual: 12, leastPixels: 12 };
const nameSink = 0.7;
const white: WaveColor = [255, 255, 255];

const getWaveStart = (width: number, gapSeconds: number): number => {
  const middle = (width - waveWidth - gapSeconds * pixelsPerSecond) / 2;
  return (
    edge + edgeSoftness * Math.log1p(Math.exp((middle - edge) / edgeSoftness))
  );
};

const above = (level: number, tall = tallest) => ({
  top: axis - lineGap - level * tall,
  bottom: axis - lineGap,
});

const below = (level: number, tall = tallest) => ({
  top: axis + lineGap,
  bottom: axis + lineGap + level * tall,
});

type Place = { start: number; width: number; scale: number };

export type TimingTexts = {
  number: string;
  above: string;
  below: string;
  fontFamily: string;
  aboveColor: string;
  belowColor: string;
  lineColor: string;
};

export type VoiceLevelAt = (secondsFromMiddle: number) => number;

export type TimingDrawing = {
  picture: TimingPicture;
  placedSeconds: number;
  aside: number;
  texts: TimingTexts;
  voices?: { singer: VoiceLevelAt; you: VoiceLevelAt; pen: boolean };
};

const createSeenAt = (drawing: TimingDrawing, place: Place) => {
  const { width, start } = place;
  const { gapSeconds } = drawing.picture;
  const overflow = start + waveWidth + gapSeconds * pixelsPerSecond - width;
  const cut = clampShare(overflow / edgeFadeOverflow);
  const figureStart = width - figureSpace;
  return (x: number) =>
    mix(1, clampShare((width - x) / edgeFade), cut) *
    mix(1, clampShare((figureStart - x) / figureFade), drawing.aside);
};

const drawClicks = (
  context: CanvasRenderingContext2D,
  drawing: TimingDrawing,
  place: Place,
) => {
  const { bars, gapSeconds, fitting, landed } = drawing.picture;
  const tall = tallest * (1 + landing * landed);
  const seenAt = createSeenAt(drawing, place);
  const placed = clickWave.map((bar, index) => {
    const { click, level } = bar;
    const { light, grown, lateSeconds = gapSeconds } = bars[index];
    const x = place.start + (index + 0.5) * waveBarStep;
    const lateX = x + lateSeconds * pixelsPerSecond;
    return { click, level, light, grown, x, lateX };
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
  const heard = placed.flatMap((bar): WaveBar[] =>
    bar.grown === 0 || isCovered(bar)
      ? []
      : [
          {
            x: bar.lateX,
            ...below(bar.level * bar.grown, tall),
            opacity: clampShare(bar.grown * 3) * seenAt(bar.lateX),
          },
        ],
  );
  const { singer, voice, fitting: green } = waveColors;
  drawWaveBars(context, played, mixWaveColors(singer, green, fitting));
  drawWaveBars(context, heard, mixWaveColors(voice, green, fitting));
};

const drawVoices = (
  context: CanvasRenderingContext2D,
  voices: NonNullable<TimingDrawing['voices']>,
  width: number,
) => {
  const xs = Array.from(
    { length: Math.floor(width / waveBarStep) },
    (_, index) => (index + 0.5) * waveBarStep,
  );
  const toSeconds = (x: number) => (x - width / 2) / pixelsPerSecond;
  drawWaveBars(
    context,
    xs.map((x) => ({ x, ...above(voices.singer(toSeconds(x))) })),
    waveColors.singer,
  );
  drawWaveBars(
    context,
    xs.map((x) => ({ x, ...below(voices.you(toSeconds(x))) })),
    waveColors.voice,
  );
};

const drawRuler = (
  context: CanvasRenderingContext2D,
  start: number,
  length: number,
) => {
  context.strokeStyle = toCssColor(white);
  context.lineWidth = 1.5;
  context.lineCap = 'round';
  context.beginPath();
  context.moveTo(start, 39);
  context.lineTo(start, 47);
  context.moveTo(start, 43);
  context.lineTo(start + length, 43);
  context.moveTo(start + length, 39);
  context.lineTo(start + length, 47);
  context.stroke();
};

const drawLine = (
  context: CanvasRenderingContext2D,
  drawing: TimingDrawing,
  width: number,
) => {
  const { picture, aside, texts } = drawing;
  const { clicks, voices, fitting } = picture;
  const end = width - figureSpace * aside;
  const lineWidth = 1.5;
  context.globalAlpha = clampShare(clicks + voices);
  context.fillStyle = texts.lineColor;
  context.fillRect(0, axis - lineWidth / 2, end, lineWidth);
  context.globalAlpha = 0.75 * clicks * (1 - fitting);
  context.fillStyle = toCssColor(waveColors.voice);
  context.fillRect(0, axis - lineWidth / 2, end, lineWidth);
};

const getTextSize = (size: typeof nameSize, scale: number): number =>
  Math.max(size.usual, size.leastPixels / scale);

const drawTexts = (
  context: CanvasRenderingContext2D,
  drawing: TimingDrawing,
  place: Place,
) => {
  const { picture, aside, texts } = drawing;
  const { clicks, voices, number, centered, fitting, gapSeconds } = picture;
  const { start, width, scale } = place;
  const names = getTextSize(nameSize, scale);
  const overRuler = Math.max(
    leastNumberX,
    start + (gapSeconds * pixelsPerSecond) / 2 + 1,
  );
  context.globalAlpha = number;
  context.font = `500 ${getTextSize(numberSize, scale)}px ${texts.fontFamily}`;
  context.textAlign = 'center';
  context.fillStyle = toCssColor(
    mixWaveColors(white, waveColors.fitting, fitting),
  );
  context.fillText(
    texts.number,
    mix(overRuler, width / 2, centered),
    numberBaseline,
  );
  context.globalAlpha =
    clampShare(clicks + voices) * (1 - fitting) * (1 - aside);
  context.font = `400 ${names}px ${texts.fontFamily}`;
  context.textAlign = 'right';
  context.fillStyle = texts.aboveColor;
  context.fillText(texts.above, width, 22);
  context.textAlign = 'left';
  context.fillStyle = texts.belowColor;
  context.fillText(
    texts.below,
    0,
    timingBox.height - 9 + (names - nameSize.usual) * nameSink,
  );
};

const getScale = (width: number, height: number): number =>
  Math.min(width / timingBox.width, height / timingBox.height);

export const toTimingSeconds = (
  canvas: HTMLCanvasElement,
  pixels: number,
): number =>
  pixels / getScale(canvas.clientWidth, canvas.clientHeight) / pixelsPerSecond;

export const drawTiming = (
  canvas: WaveCanvas,
  drawing: TimingDrawing,
): void => {
  const { context } = canvas;
  const { picture, placedSeconds, voices } = drawing;
  const scale = getScale(canvas.width, canvas.height);
  const width = canvas.width / scale;
  const place = { start: getWaveStart(width, placedSeconds), width, scale };
  context.scale(scale, scale);
  drawLine(context, drawing, width);
  if (picture.clicks > 0) {
    context.globalAlpha = picture.clicks;
    drawClicks(context, drawing, place);
  }
  if (voices && picture.voices > 0) {
    context.globalAlpha = picture.voices;
    drawVoices(context, voices, width);
    if (voices.pen) {
      context.fillStyle = toCssColor(white);
      context.fillRect(width / 2 - 0.75, 48, 1.5, 136);
    }
  }
  const length = picture.gapSeconds * pixelsPerSecond;
  context.globalAlpha = picture.ruler * clampShare(length / 4);
  drawRuler(context, place.start + 1, length);
  drawTexts(context, drawing, place);
  context.globalAlpha = 1;
};
