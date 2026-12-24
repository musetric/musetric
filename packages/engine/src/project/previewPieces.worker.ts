import { crossFrames, fade } from '../player/recordingPieces.cross.js';
import { alignFrames } from './previewAlignment.worker.js';

export type Drawn = {
  offset: number;
  samples: Float32Array<ArrayBuffer>;
  rising?: number;
};

export const endOf = (drawn: Drawn) => drawn.offset + drawn.samples.length;

export const joined = (first: Drawn, second: Drawn): Drawn => {
  const samples = new Float32Array(
    second.offset + second.samples.length - first.offset,
  );
  samples.set(first.samples);
  samples.set(second.samples, second.offset - first.offset);
  return { ...first, samples };
};

export const rise = (samples: Float32Array) => {
  const reach = Math.min(crossFrames, samples.length);
  for (let index = 0; index < reach; index += 1) {
    samples[index] *= 1 - fade(index, reach);
  }
  return reach;
};

const drawnUnder = (ahead: readonly Drawn[], start: number, end: number) => {
  const under = new Float32Array(end - start).fill(Number.NaN);
  for (const drawn of ahead) {
    const from = Math.max(start, drawn.offset);
    const to = Math.min(end, endOf(drawn));
    if (from < to) {
      under.set(
        drawn.samples.subarray(from - drawn.offset, to - drawn.offset),
        from - start,
      );
    }
  }
  return under;
};

export const heardUnder = (
  ahead: readonly Drawn[],
  start: number,
  end: number,
) => {
  const under = drawnUnder(ahead, start, end);
  for (const { offset, rising = 0 } of ahead) {
    under.fill(
      Number.NaN,
      Math.max(0, offset - start),
      Math.max(0, offset + rising - start),
    );
  }
  return under;
};

export const crossInto = (laid: Drawn, ahead: readonly Drawn[]): boolean => {
  const end = endOf(laid);
  if (!ahead.some((drawn) => endOf(drawn) > end)) {
    return false;
  }
  const reach = Math.min(crossFrames, laid.samples.length);
  const base = laid.samples.length - reach;
  const under = drawnUnder(ahead, end - reach, end);
  for (let index = 0; index < reach; index += 1) {
    const kept = fade(index, reach);
    const drawn = Number.isNaN(under[index]) ? 0 : under[index];
    laid.samples[base + index] =
      laid.samples[base + index] * kept + drawn * (1 - kept);
  }
  return true;
};

export const keepOwn = (own: Drawn | undefined, laid: Drawn): Drawn => {
  const kept =
    own && own.offset <= laid.offset && laid.offset <= endOf(own)
      ? joined(own, laid)
      : laid;
  const from = Math.max(0, kept.samples.length - alignFrames);
  return { offset: kept.offset + from, samples: kept.samples.slice(from) };
};
