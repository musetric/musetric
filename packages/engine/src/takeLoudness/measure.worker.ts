import {
  finishLoudness,
  hearLoudness,
  openLoudness,
} from '@musetric/dsp/capture';
import { type TakeSource } from '../project/takeTracks.worker.js';
import { type HeardRun } from './protocol.cross.js';
import { createTopsMeter } from './topsMeter.worker.js';

const letOthersRun = async () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve);
  });

const hearSource = async (
  source: TakeSource,
  sampleRate: number,
  signal: AbortSignal,
): Promise<Pick<HeardRun, 'lufs' | 'topDb'>> => {
  const handle = openLoudness(sampleRate);
  const meter = createTopsMeter(sampleRate);
  try {
    for (const index of source.pageStarts.keys()) {
      const page = await source.read(index, signal);
      const samples = page.samples ?? new Float32Array(page.frameCount);
      hearLoudness(handle, samples);
      meter.hear(samples);
      await letOthersRun();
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
