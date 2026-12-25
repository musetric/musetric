export const waveBarStep = 5;

const barWidth = 3;
const barCap = barWidth / 2;

export type WaveColor = readonly [number, number, number];

export const waveColors = {
  singer: [200, 200, 200],
  voice: [144, 202, 249],
  fitting: [102, 187, 106],
  broken: [255, 167, 38],
} as const satisfies Record<string, WaveColor>;

export const mixWaveColors = (
  from: WaveColor,
  to: WaveColor,
  share: number,
): WaveColor => {
  const mix = (index: 0 | 1 | 2) =>
    Math.round(from[index] + (to[index] - from[index]) * share);
  return [mix(0), mix(1), mix(2)];
};

export const toCssColor = (color: WaveColor): string =>
  `rgb(${color.join(' ')})`;

export type WaveCanvas = {
  context: CanvasRenderingContext2D;
  width: number;
  height: number;
};

export const openWaveCanvas = (
  canvas: HTMLCanvasElement,
): WaveCanvas | undefined => {
  const { clientWidth: width, clientHeight: height } = canvas;
  const context = canvas.getContext('2d');
  if (!context || width === 0 || height === 0) {
    return undefined;
  }
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  return { context, width, height };
};

export type WaveBar = {
  x: number;
  top: number;
  bottom: number;
  opacity?: number;
};

export const drawWaveBars = (
  context: CanvasRenderingContext2D,
  bars: readonly WaveBar[],
  color: WaveColor,
): void => {
  const layer = context.globalAlpha;
  context.lineCap = 'round';
  context.lineWidth = barWidth;
  context.strokeStyle = toCssColor(color);
  let shown = bars[0]?.opacity ?? 1;
  const drawShown = () => {
    context.globalAlpha = layer * shown;
    context.stroke();
  };
  context.beginPath();
  for (const { x, top, bottom, opacity = 1 } of bars) {
    if (opacity !== shown) {
      drawShown();
      context.beginPath();
      shown = opacity;
    }
    const middle = (top + bottom) / 2;
    context.moveTo(x, Math.min(top + barCap, middle - 0.01));
    context.lineTo(x, Math.max(bottom - barCap, middle + 0.01));
  }
  drawShown();
  context.globalAlpha = layer;
};
