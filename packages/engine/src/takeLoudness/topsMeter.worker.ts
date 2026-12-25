import { heardBlockSeconds } from './protocol.cross.js';

const silentDb = -120;

export type TopsMeter = {
  hear: (samples: Float32Array) => void;
  tops: () => readonly number[];
};

export const createTopsMeter = (sampleRate: number): TopsMeter => {
  const blockEnd = (block: number) =>
    Math.floor((block + 1) * sampleRate * heardBlockSeconds);
  const measured: number[] = [];
  let frame = 0;
  let top = 0;
  let last = 0;
  let beforeLast = 0;

  return {
    hear: (samples) => {
      for (const sample of samples) {
        const level = Math.abs(sample);
        top = Math.max(top, Math.min(level, last, beforeLast));
        beforeLast = last;
        last = level;
        frame += 1;
        if (frame >= blockEnd(measured.length)) {
          measured.push(top > 0 ? 20 * Math.log10(top) : silentDb);
          top = 0;
        }
      }
    },
    tops: () => measured,
  };
};
