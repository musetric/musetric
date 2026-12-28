import { measureTakeLoudness } from '../takeLoudness/measure.worker.js';
import { measureTakeShift } from '../takeShift/measure.worker.js';
import { type EngineProjectInboundMethods } from './protocol.cross.js';
import { type Singer } from './sungPages.worker.js';
import { type HeldTake } from './takePages.worker.js';
import { sungSources } from './takeSources.worker.js';
import { type TakeSource } from './takeTracks.worker.js';

export type CreateTakeHearingOptions = {
  sampleRate: number;
  getSinger: () => Singer | undefined;
  answers: Pick<EngineProjectInboundMethods, 'takeHeard' | 'takeUnheard'>;
};

export type HearTake = (
  takeId: string,
  take: HeldTake | undefined,
  lifetime: AbortSignal,
) => Promise<void>;

export const createTakeHearing = (
  options: CreateTakeHearingOptions,
): HearTake => {
  const { sampleRate, getSinger, answers } = options;
  let hearing = new AbortController();

  const measureShift = async (
    sources: readonly TakeSource[],
    signal: AbortSignal,
  ) => {
    const singer = getSinger();
    try {
      return (
        singer &&
        (await measureTakeShift({ ...singer, sources, sampleRate }, signal))
      );
    } catch (error) {
      signal.throwIfAborted();
      console.error('Failed to measure the shift of a take', error);
      return undefined;
    }
  };

  return async (takeId, take, lifetime) => {
    if (!take) {
      answers.takeUnheard({ takeId });
      return;
    }
    hearing.abort();
    const own = new AbortController();
    hearing = own;
    const signal = AbortSignal.any([own.signal, lifetime]);
    try {
      const sources = sungSources(take, sampleRate);
      const runs = await measureTakeLoudness(sources, sampleRate, signal);
      const lateSeconds = await measureShift(sources, signal);
      own.signal.throwIfAborted();
      answers.takeHeard({ takeId, gainDb: take.gainDb, runs, lateSeconds });
    } catch (error) {
      if (!signal.aborted) {
        console.error('Failed to measure the loudness of a take', error);
        answers.takeUnheard({ takeId });
      }
    }
  };
};
