import {
  finishLoudness,
  hearLoudness,
  openLoudness,
} from '@musetric/dsp/capture';
import { type TakeSource } from '../project/takeTracks.worker.js';
import { type TrackPage } from '../project/trackReads.worker.js';
import { type HeardRun } from './protocol.cross.js';
import { createTopsMeter } from './topsMeter.worker.js';

const letOthersRun = async () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve);
  });

const pagesAhead = 4;
const workMs = 8;

const readInOrder = (
  source: TakeSource,
  signal: AbortSignal,
): (() => Promise<TrackPage>) => {
  const reads: Promise<TrackPage>[] = [];
  let next = 0;
  return async () => {
    while (next < source.pageStarts.length && reads.length < pagesAhead) {
      const read = source.read(next, signal);
      read.catch(() => undefined);
      reads.push(read);
      next += 1;
    }
    const [read] = reads.splice(0, 1);
    return read;
  };
};

const hearSource = async (
  source: TakeSource,
  sampleRate: number,
  signal: AbortSignal,
): Promise<Pick<HeardRun, 'lufs' | 'topDb'>> => {
  const handle = openLoudness(sampleRate);
  const meter = createTopsMeter(sampleRate);
  const readNext = readInOrder(source, signal);
  let workedMs = 0;
  try {
    for (let index = 0; index < source.pageStarts.length; index += 1) {
      const page = await readNext();
      const samples = page.samples ?? new Float32Array(page.frameCount);
      const begunMs = performance.now();
      hearLoudness(handle, samples);
      meter.hear(samples);
      workedMs += performance.now() - begunMs;
      if (workedMs >= workMs) {
        await letOthersRun();
        workedMs = 0;
      }
      signal.throwIfAborted();
    }
  } catch (error) {
    finishLoudness(handle);
    throw error;
  }
  const blocks = finishLoudness(handle);
  if (!blocks) {
    throw new Error('The loudness of a take was not measured');
  }
  const raise = (level: number) => level + source.gainDb;
  return {
    lufs: Array.from(blocks, raise),
    topDb: meter.tops().map(raise),
  };
};

export const measureTakeLoudness = async (
  sources: readonly TakeSource[],
  sampleRate: number,
  signal: AbortSignal,
): Promise<HeardRun[]> => {
  const runs: HeardRun[] = [];
  for (const source of sources) {
    runs.push({
      songSeconds: source.songStartFrame / sampleRate,
      tempo: source.tempo,
      ...(await hearSource(source, sampleRate, signal)),
    });
  }
  return runs;
};
