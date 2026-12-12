import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { getOutputLatencyFrameCount } from '../state.js';
import { readEpochMs } from './playhead.cross.js';

export type OutputDelay = {
  readOutputOffset: () => number | undefined;
  readSoundingUntilMs: () => number;
};

export type CreateOutputDelayOptions = {
  outputClock: EngineOutputClock;
  store: Store<EngineStoreState>;
  sampleRate: number;
};

export const createOutputDelay = (
  options: CreateOutputDelayOptions,
): OutputDelay => {
  const { outputClock, store, sampleRate } = options;

  const readAddedSeconds = () => {
    const state = store.get();
    return (
      (getOutputLatencyFrameCount(state) - state.outputLatencyFrameCount) /
      sampleRate
    );
  };

  return {
    readOutputOffset: () => {
      const reading = outputClock.read();
      return reading && reading.clockOffset - readAddedSeconds();
    },
    readSoundingUntilMs: () => {
      const reading = outputClock.read();
      const ahead = reading?.leastAhead ?? reading?.renderAhead ?? 0;
      return readEpochMs() + Math.max(0, ahead + readAddedSeconds()) * 1000;
    },
  };
};
