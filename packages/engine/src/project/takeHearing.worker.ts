import { measureTakeLoudness } from '../takeLoudness/measure.worker.js';
import { type HeardTake } from '../takeLoudness/protocol.cross.js';
import { type HeldTake } from './takePages.worker.js';
import { sungSources } from './takeSources.worker.js';

export type HearTake = (
  take: HeldTake | undefined,
  left: AbortSignal,
) => Promise<void>;

export type CreateTakeHearingOptions = {
  sampleRate: number;
  onHeard: (heard: HeardTake) => void;
};

export const createTakeHearing = (
  options: CreateTakeHearingOptions,
): HearTake => {
  const { sampleRate, onHeard } = options;
  let hearing = new AbortController();

  return async (take, left) => {
    if (!take) {
      return;
    }
    hearing.abort();
    hearing = new AbortController();
    const signal = AbortSignal.any([hearing.signal, left]);
    try {
      const sources = sungSources(take, sampleRate);
      const runs = await measureTakeLoudness(sources, sampleRate, signal);
      onHeard({ takeId: take.takeId, runs });
    } catch (error) {
      if (!signal.aborted) {
        console.error('Failed to measure the loudness of a take', error);
      }
    }
  };
};
