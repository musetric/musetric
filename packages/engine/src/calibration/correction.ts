import { type AudioDevice } from '@musetric/audio/recording';
import { type OutputDelaySource } from '../audioOutput/outputDelay.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineKind } from '../protocol.cross.js';
import {
  type EngineState,
  getInputLatencyFrameCount,
  getOutputLatencyFrameCount,
} from '../state.js';
import {
  type CalibrationLatencyStore,
  createCalibrationLatencyStore,
  type StoredLatency,
} from './storage.js';

const routeToleranceSeconds = 0.03;
const renderQuantumFrameCount = 128;

const isSameRoute = (
  state: EngineState,
  outputLatencyFrameCount: number,
  sampleRate: number,
) =>
  Math.abs(state.outputLatencyFrameCount - outputLatencyFrameCount) <=
  routeToleranceSeconds * sampleRate;

const clearCorrection = (state: EngineStoreState) => {
  state.latencyCorrectionFrameCount = 0;
  state.outputCorrectionFrameCount = undefined;
  state.correctedOutputLatencyFrameCount = undefined;
  state.latencySource = 'estimated';
};

const isUnderQuantum = (frameCount: number) =>
  frameCount < renderQuantumFrameCount;

const awaitsOutputLatency = (stored: StoredLatency, state: EngineState) =>
  stored.outputDelaySource !== 'latency' &&
  isUnderQuantum(stored.outputLatencyFrameCount) &&
  !isUnderQuantum(state.outputLatencyFrameCount);

const moveToOutputLatency = (
  stored: StoredLatency,
  state: EngineState,
): StoredLatency => {
  const { outputLatencyFrameCount, outputLatencyFloorFrameCount } = state;
  const moved: StoredLatency = {
    ...stored,
    outputLatencyFrameCount,
    outputDelaySource: 'latency',
  };
  if (stored.outputCorrectionFrameCount !== undefined) {
    return {
      ...moved,
      outputCorrectionFrameCount:
        stored.outputCorrectionFrameCount -
        (outputLatencyFrameCount - stored.outputLatencyFrameCount),
    };
  }
  const heardShift =
    Math.max(outputLatencyFrameCount, outputLatencyFloorFrameCount) -
    Math.max(stored.outputLatencyFrameCount, outputLatencyFloorFrameCount);
  return {
    ...moved,
    latencyCorrectionFrameCount:
      stored.latencyCorrectionFrameCount - heardShift,
  };
};

const restoreLatencyState = (
  store: Store<EngineStoreState>,
  latencyStore: CalibrationLatencyStore,
  devicePairKey: string,
  outputDelaySource: OutputDelaySource | undefined,
) => {
  const current = store.get();
  const found = latencyStore.find(
    devicePairKey,
    current.outputLatencyFrameCount,
  );
  const stored =
    found !== undefined &&
    outputDelaySource === 'latency' &&
    awaitsOutputLatency(found, current)
      ? moveToOutputLatency(found, current)
      : found;
  if (stored !== undefined && stored !== found) {
    latencyStore.set(devicePairKey, stored);
  }
  store.update((state) => {
    state.latencyDevicePairKey = devicePairKey;
    if (stored) {
      state.latencyCorrectionFrameCount = stored.latencyCorrectionFrameCount;
      state.outputCorrectionFrameCount = stored.outputCorrectionFrameCount;
      state.correctedOutputLatencyFrameCount = stored.outputLatencyFrameCount;
      state.latencySource = stored.source;
    } else {
      clearCorrection(state);
    }
  });
};

const hasHiddenInputs = (devices: AudioDevice[]) =>
  devices.some(
    (device) => device.kind === 'audioinput' && device.deviceId === '',
  );

export type LatencyCorrection = {
  restore: (devicePairKey: string) => void;
  save: (
    targetLatencyFrameCount: number,
    source: 'manual' | 'calibrated',
    roundTripFrameCount?: number,
  ) => void;
};

export type CreateLatencyCorrectionOptions = {
  engine: EngineKind;
  outputDelaySource?: OutputDelaySource;
  sampleRate: number;
  store: Store<EngineStoreState>;
  sendLatency: () => void;
};

export const createLatencyCorrection = (
  options: CreateLatencyCorrectionOptions,
): LatencyCorrection => {
  const { engine, outputDelaySource, sampleRate, store, sendLatency } = options;
  const latencyStore = createCalibrationLatencyStore(
    Math.round(routeToleranceSeconds * sampleRate),
    engine,
  );

  const restore = (devicePairKey: string) => {
    const lastDevicePairKey = hasHiddenInputs(store.get().audioDevices)
      ? latencyStore.getLastDevicePairKey()
      : undefined;
    restoreLatencyState(
      store,
      latencyStore,
      lastDevicePairKey ?? devicePairKey,
      outputDelaySource,
    );
    sendLatency();
  };

  const save = (
    targetLatencyFrameCount: number,
    source: 'manual' | 'calibrated',
    roundTripFrameCount?: number,
  ) => {
    const state = store.get();
    const outputCorrectionFrameCount =
      roundTripFrameCount === undefined
        ? state.outputCorrectionFrameCount
        : targetLatencyFrameCount - roundTripFrameCount;
    const latencyCorrectionFrameCount =
      roundTripFrameCount === undefined
        ? targetLatencyFrameCount -
          getInputLatencyFrameCount(state) -
          getOutputLatencyFrameCount(state)
        : 0;
    store.update((draft) => {
      draft.latencyCorrectionFrameCount = latencyCorrectionFrameCount;
      draft.outputCorrectionFrameCount = outputCorrectionFrameCount;
      draft.correctedOutputLatencyFrameCount = draft.outputLatencyFrameCount;
      draft.latencySource = source;
    });
    sendLatency();
    if (state.latencyDevicePairKey !== undefined) {
      latencyStore.set(state.latencyDevicePairKey, {
        outputLatencyFrameCount: state.outputLatencyFrameCount,
        latencyCorrectionFrameCount,
        outputCorrectionFrameCount,
        source,
        outputDelaySource,
      });
    }
  };

  store.subscribe(
    (state) => state.latencyDevicePairKey,
    (devicePairKey) => {
      if (devicePairKey !== undefined) {
        restore(devicePairKey);
      }
    },
  );
  store.subscribe(
    (state) => state.outputLatencyFrameCount,
    () => {
      const state = store.get();
      const corrected = state.correctedOutputLatencyFrameCount;
      const moves =
        outputDelaySource === 'latency' &&
        corrected !== undefined &&
        isUnderQuantum(corrected) &&
        !isUnderQuantum(state.outputLatencyFrameCount);
      if (corrected === undefined || moves) {
        if (state.latencyDevicePairKey !== undefined) {
          restore(state.latencyDevicePairKey);
        }
        return;
      }
      if (!isSameRoute(state, corrected, sampleRate)) {
        store.update(clearCorrection);
        sendLatency();
      }
    },
  );

  return { restore, save };
};
