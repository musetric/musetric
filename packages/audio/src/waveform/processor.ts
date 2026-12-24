import { type WaveformColors } from './colors.es.js';
import { createWaveformDraw } from './draw.js';
import { generateWaveformSegments } from './generateSegments.js';
import { type WaveformSpan } from './span.es.js';

const wholeSong: WaveformSpan = { from: 0, to: 1 };

export type WaveformPart = {
  wavePeaks: Float32Array;
  gain?: number;
  place?: WaveformSpan;
};

const getSegments = (part: WaveformPart, view: WaveformSpan) => {
  const { wavePeaks, gain, place = wholeSong } = part;
  const count = Math.floor(wavePeaks.length / 2);
  const getIndex = (share: number) =>
    ((share - place.from) / (place.to - place.from)) * count;
  const from = getIndex(view.from);
  const to = getIndex(view.to);
  const first = Math.max(0, Math.floor(from - 1));
  const end = Math.min(count, Math.ceil(to + 1));
  return {
    segments: generateWaveformSegments(
      wavePeaks.subarray(first * 2, Math.max(first, end) * 2),
      end - first,
      gain,
    ),
    first,
    count,
    span: { from, to },
  };
};

export type WaveformProcessor = {
  setColors: (colors: WaveformColors) => void;
  render: (parts: readonly WaveformPart[], view?: WaveformSpan) => void;
};

export const createWaveformProcessor = (
  canvas: OffscreenCanvas,
  presetColors: WaveformColors,
): WaveformProcessor => {
  const draw = createWaveformDraw(canvas);
  let colors = presetColors;

  return {
    setColors: (nextColors) => {
      colors = nextColors;
    },
    render: (parts, view = wholeSong) => {
      draw.run(
        parts.map((part) => getSegments(part, view)),
        colors,
      );
    },
  };
};
