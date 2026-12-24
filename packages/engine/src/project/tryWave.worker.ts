import { type TryWave } from './protocol.cross.js';

const pointFrameCount = 512;

export type TrySamples = {
  takeId: string;
  startFrame: number;
  samples: Float32Array;
  frameCount: number;
  gainDb: number;
};

export const measureTryWave = (
  sung: TrySamples,
  fromFrame: number,
  toFrame: number,
): TryWave => {
  const { samples, frameCount } = sung;
  const gain = 10 ** (sung.gainDb / 20);
  const firstPoint = Math.floor(fromFrame / pointFrameCount);
  const endPoint = Math.ceil(toFrame / pointFrameCount);
  const peaks = new Float32Array(Math.max(0, endPoint - firstPoint) * 2);
  for (let point = firstPoint; point < endPoint; point += 1) {
    const start = point * pointFrameCount;
    const end = Math.min(frameCount, start + pointFrameCount);
    let low = Infinity;
    let high = -Infinity;
    for (let frame = start; frame < end; frame += 1) {
      low = Math.min(low, samples[frame]);
      high = Math.max(high, samples[frame]);
    }
    peaks[(point - firstPoint) * 2] = low * gain;
    peaks[(point - firstPoint) * 2 + 1] = high * gain;
  }
  return {
    tryId: sung.takeId,
    startFrame: sung.startFrame,
    pointFrameCount,
    firstPoint,
    peaks,
  };
};
