import { assertDefined } from '@musetric/utils';
import { type WaveformColors } from './colors.es.js';
import { type WaveformSegment } from './generateSegments.js';
import { type WaveformSpan } from './span.es.js';

export type WaveformDrawnPart = {
  segments: WaveformSegment[];
  first: number;
  count: number;
  span: WaveformSpan;
};

type DrawPartOptions = {
  context: OffscreenCanvasRenderingContext2D;
  part: WaveformDrawnPart;
  width: number;
  height: number;
  color: string;
};

const drawPart = (options: DrawPartOptions): void => {
  const { context, part, width, height, color } = options;
  const { segments, first, count, span } = part;
  const getX = (index: number) =>
    (width * (index - span.from)) / (span.to - span.from);
  const getY = (value: number) => (height * (1 - value)) / 2;
  const left = Math.max(0, getX(0));
  const right = Math.min(width, getX(count));
  if (!segments.length || right <= left) {
    return;
  }

  context.save();
  context.beginPath();
  context.rect(left, 0, right - left, height);
  context.clip();
  context.clearRect(left, 0, right - left, height);

  context.strokeStyle = color;
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(left, height / 2);
  context.lineTo(right, height / 2);
  context.stroke();

  context.fillStyle = color;
  context.beginPath();
  const points = segments.map((segment, index) => ({
    x: getX(first + index + 0.5),
    top: getY(segment.max),
    bottom: getY(segment.min),
  }));
  for (const { x, top } of points) {
    context.lineTo(x, top);
  }
  for (const { x, bottom } of points.toReversed()) {
    context.lineTo(x, bottom);
  }
  context.closePath();
  context.fill();
  context.restore();
};

export type WaveformDraw = {
  run: (parts: readonly WaveformDrawnPart[], colors: WaveformColors) => void;
};

export const createWaveformDraw = (canvas: OffscreenCanvas): WaveformDraw => {
  const context = assertDefined(
    canvas.getContext('2d'),
    'Context 2D not available on the canvas',
  );

  const ref: WaveformDraw = {
    run: (parts, colors) => {
      const { width, height } = canvas;

      context.clearRect(0, 0, width, height);
      for (const part of parts) {
        drawPart({ context, part, width, height, color: colors.foreground });
      }
    },
  };
  return ref;
};
