import {
  finishLoudness,
  hearLoudness,
  openLoudness,
} from '@musetric/dsp/capture';
import { type TakeSource } from '../project/takeTracks.worker.js';
import { type HeardRun } from './protocol.cross.js';

const letOthersRun = async () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve);
  });

const hearSource = async (
  source: TakeSource,
  sampleRate: number,
  signal: AbortSignal,
): Promise<number[]> => {
  const handle = openLoudness(sampleRate);
  try {
    for (const index of source.pageStarts.keys()) {
      const page = await source.read(index, signal);
      hearLoudness(handle, page.samples ?? new Float32Array(page.frameCount));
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
  return Array.from(blocks, (level) => level + source.gainDb);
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
      lufs: await hearSource(source, sampleRate, signal),
    });
  }
  return runs;
};
