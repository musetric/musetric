import { type WaveformPart } from '@musetric/audio/waveform';
import { type WaveformTryPatch } from './protocol.cross.js';

type SungWave = Omit<WaveformTryPatch, 'firstPoint'> & {
  pointCount: number;
  inserted: boolean;
};

export type WaveformTry = {
  draw: (patch: WaveformTryPatch) => void;
  hide: (tryId: string) => void;
  markInserted: (tryId: string) => void;
  forgetInserted: () => void;
  read: () => WaveformPart | undefined;
};

export const createTryWave = (): WaveformTry => {
  let sung: SungWave | undefined = undefined;

  return {
    draw: (patch) => {
      const { firstPoint, ...wave } = patch;
      const pointCount = firstPoint + patch.peaks.length / 2;
      const last =
        sung?.tryId === patch.tryId && sung.start === patch.start
          ? sung
          : { peaks: new Float32Array(0), pointCount: 0 };
      let { peaks } = last;
      if (pointCount * 2 > peaks.length) {
        peaks = new Float32Array(pointCount * 4);
        peaks.set(last.peaks);
      }
      peaks.set(patch.peaks, firstPoint * 2);
      sung = {
        ...wave,
        peaks,
        pointCount: Math.max(last.pointCount, pointCount),
        inserted: false,
      };
    },
    hide: (tryId) => {
      if (sung?.tryId === tryId) {
        sung = undefined;
      }
    },
    markInserted: (tryId) => {
      if (sung?.tryId === tryId) {
        sung.inserted = true;
      }
    },
    forgetInserted: () => {
      if (sung?.inserted) {
        sung = undefined;
      }
    },
    read: () =>
      sung && {
        wavePeaks: sung.peaks.subarray(0, sung.pointCount * 2),
        place: {
          from: sung.start,
          to: sung.start + sung.pointCount * sung.pointLength,
        },
      },
  };
};
