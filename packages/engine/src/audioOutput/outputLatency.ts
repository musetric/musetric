import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineOutputClock } from './outputClock.js';

export type FollowOutputLatencyOptions = {
  store: Store<EngineStoreState>;
  outputClock: EngineOutputClock;
  sampleRate: number;
  onChanged: () => void;
};

export const followOutputLatency = (options: FollowOutputLatencyOptions) => {
  const { store, outputClock, sampleRate, onChanged } = options;
  outputClock.subscribe((reading) => {
    const frameCount = Math.round(reading.renderAhead * sampleRate);
    const reportedFrameCount =
      reading.reportedLatency === undefined
        ? undefined
        : Math.round(reading.reportedLatency * sampleRate);
    const processed = reading.processed ?? false;
    const current = store.get();
    if (
      frameCount !== current.outputLatencyFrameCount ||
      reportedFrameCount !== current.reportedOutputLatencyFrameCount ||
      processed !== current.outputProcessed
    ) {
      store.update((state) => {
        state.outputLatencyFrameCount = frameCount;
        state.reportedOutputLatencyFrameCount = reportedFrameCount;
        state.outputProcessed = processed;
      });
      onChanged();
    }
  });
};
