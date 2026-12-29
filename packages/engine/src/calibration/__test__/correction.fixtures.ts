import { vi } from 'vitest';
import { type OutputClockBasis } from '../../audioOutput/outputClockBasis.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type EngineKind } from '../../protocol.cross.js';
import {
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
} from '../../state.js';
import { createLatencyCorrection } from '../correction.js';
import { type StoredLatency } from '../storage.js';

const latencyKeys: Record<EngineKind, string> = {
  browser: 'musetric.calibration.latencyByDevicePair',
  native: 'musetric.calibration.native.latencyByDevicePair',
};
export const pairKey = 'audioinput:microphone|audiooutput:speakers';
export const quantum = 128;

export const calibrated = (
  outputLatencyFrameCount: number,
  outputCorrectionFrameCount: number,
): StoredLatency => ({
  outputLatencyFrameCount,
  latencyCorrectionFrameCount: 0,
  outputCorrectionFrameCount,
  source: 'calibrated',
});

export const createStage = (
  basis: OutputClockBasis | undefined,
  routes: StoredLatency[],
  engine: EngineKind = 'browser',
) => {
  const latencyKey = latencyKeys[engine];
  const storage = new Map([
    [latencyKey, JSON.stringify({ [pairKey]: routes })],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
    removeItem: storage.delete.bind(storage),
  });
  const store = createStore(initialEngineState);
  const wakeOutput = vi.fn(async () => Promise.resolve(true));
  const correction = createLatencyCorrection({
    engine,
    outputClockBasis: basis,
    sampleRate: 48_000,
    store,
    sendLatency: () => undefined,
    wakeOutput,
  });
  return {
    store,
    correction,
    wakeOutput,
    open: (floorFrameCount = 0) => {
      store.update((state) => {
        state.outputLatencyFloorFrameCount = floorFrameCount;
        state.latencyDevicePairKey = pairKey;
      });
    },
    hear: (frameCount: number) => {
      store.update((state) => {
        state.outputLatencyFrameCount = frameCount;
      });
    },
    process: (processed: boolean) => {
      store.update((state) => {
        state.outputProcessed = processed;
      });
    },
    time: (roundTripFrameCount: number) => {
      store.update((state) => {
        state.timedRoundTripFrameCount = roundTripFrameCount;
      });
    },
    report: (frameCount: number) => {
      store.update((state) => {
        state.reportedOutputLatencyFrameCount = frameCount;
      });
    },
    state: () => store.get(),
    heard: () => getOutputLatencyFrameCount(store.get()),
    recording: () => getRecordingLatencyFrameCount(store.get()),
    saved: (): unknown => {
      const saved: unknown = JSON.parse(storage.get(latencyKey) ?? '{}');
      return saved;
    },
  };
};
