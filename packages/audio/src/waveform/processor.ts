import { type WaveformColors } from './colors.es.js';
import { createWaveformDraw } from './draw.js';
import { generateWaveformSegments } from './generateSegments.js';
import { type WaveformSpan } from './span.es.js';

const wholeWave: WaveformSpan = { from: 0, to: 1 };

export type WaveformProcessor = {
  setColors: (colors: WaveformColors) => void;
  render: (wavePeaks: Float32Array, gain?: number, view?: WaveformSpan) => void;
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
    render: (wavePeaks, gain, view = wholeWave) => {
      const count = Math.floor(wavePeaks.length / 2);
      const from = view.from * count - 0.5;
      const to = view.to * count - 0.5;
      const first = Math.max(0, Math.floor(from));
      const end = Math.min(count, Math.ceil(to) + 1);
      const segments = generateWaveformSegments(
        wavePeaks.subarray(first * 2, end * 2),
        end - first,
        gain,
      );
      draw.run(segments, { from: from - first, to: to - first }, colors);
    },
  };
};
