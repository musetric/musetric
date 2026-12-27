import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { readEpochMs } from '../common/epochTime.cross.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { getOutputLatencyFrameCount } from '../state.js';
import { type SentStop } from './playhead.cross.js';
import { type PlayerOutboundMethods } from './protocol.cross.js';

export type OutputDelay = {
  readOffset: () => number | undefined;
  publish: () => void;
  readStop: (command: number) => SentStop;
};

export type CreateOutputDelayOptions = {
  port: { methods: PlayerOutboundMethods };
  outputClock: EngineOutputClock;
  store: Store<EngineStoreState>;
  sampleRate: number;
};

export const createOutputDelay = (
  options: CreateOutputDelayOptions,
): OutputDelay => {
  const { port, outputClock, store, sampleRate } = options;

  const readAddedSeconds = () => {
    const state = store.get();
    return (
      (getOutputLatencyFrameCount(state) - state.outputLatencyFrameCount) /
      sampleRate
    );
  };

  const readOffset = () => {
    const reading = outputClock.read();
    return reading ? reading.clockOffset - readAddedSeconds() : undefined;
  };

  return {
    readOffset,
    publish: () => {
      const outputOffset = readOffset();
      if (outputOffset !== undefined) {
        port.methods.setOutputClock({ outputOffset });
      }
    },
    readStop: (command) => {
      const reading = outputClock.read();
      const ahead = reading?.leastAhead ?? reading?.renderAhead ?? 0;
      const aheadMs = Math.max(0, ahead + readAddedSeconds()) * 1000;
      return { command, soundingUntilMs: readEpochMs() + aheadMs };
    },
  };
};
