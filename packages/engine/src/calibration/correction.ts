import { type AudioDevice } from '@musetric/audio/recording';
import {
  type OutputClockBasis,
  renderQuantumFrameCount,
} from '../audioOutput/outputClockBasis.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineKind } from '../protocol.cross.js';
import {
  type EngineState,
  getInputLatencyFrameCount,
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
  type HeardClick,
} from '../state.js';
import { createDelayDoubt } from './delayDoubt.js';
import { recheckDelay } from './delayWatch.js';
import { isSameLatencyRoute } from './latencyRoutes.cross.js';
import { isSameRecordingLatency } from './limits.js';
import {
  type CalibrationLatencyStore,
  createCalibrationLatencyStore,
  type StoredLatency,
} from './storage.js';
import { settleUnheardDelay } from './unheardDelay.js';

const routeToleranceSeconds = 0.03;

const readHeardClick = (
  stored: StoredLatency | undefined,
): HeardClick | undefined => {
  const gapFrameCount =
    stored?.heardGapFrameCount ??
    (stored?.source === 'calibrated' ? 0 : undefined);
  return gapFrameCount === undefined
    ? undefined
    : { gapFrameCount, sure: true, recorded: false };
};

const clearCorrection = (state: EngineStoreState) => {
  state.latencyCorrectionFrameCount = 0;
  state.outputCorrectionFrameCount = undefined;
  state.correctedOutputLatencyFrameCount = undefined;
  state.correctedOutputProcessed = undefined;
  state.latencySource = 'estimated';
  state.latencyConfirmed = false;
};

const toQuantumBasis = (
  stored: StoredLatency,
  outputLatencyFloorFrameCount: number,
): StoredLatency => {
  const { outputLatencyFrameCount, outputCorrectionFrameCount } = stored;
  if (outputLatencyFrameCount === renderQuantumFrameCount) {
    return stored;
  }
  const heardFrameCount =
    outputCorrectionFrameCount === undefined
      ? Math.max(outputLatencyFrameCount, outputLatencyFloorFrameCount)
      : outputLatencyFrameCount + outputCorrectionFrameCount;
  return {
    ...stored,
    outputLatencyFrameCount: renderQuantumFrameCount,
    outputCorrectionFrameCount: heardFrameCount - renderQuantumFrameCount,
  };
};

const readKeptOutputCorrection = (
  state: EngineState,
  basis: OutputClockBasis | undefined,
) =>
  state.outputCorrectionFrameCount === undefined && basis === 'quantum'
    ? getOutputLatencyFrameCount(state) - state.outputLatencyFrameCount
    : state.outputCorrectionFrameCount;

const findStored = (
  latencyStore: CalibrationLatencyStore,
  devicePairKey: string,
  state: EngineStoreState,
  basis: OutputClockBasis | undefined,
) => {
  if (basis !== 'quantum') {
    return latencyStore.find(
      devicePairKey,
      state.outputLatencyFrameCount,
      state.outputProcessed,
    );
  }
  const latest = latencyStore.findLatest(devicePairKey);
  return latest && toQuantumBasis(latest, state.outputLatencyFloorFrameCount);
};

type RestoredPair = {
  devicePairKey: string;
  shownNow: boolean;
};

const restoreLatencyState = (
  store: Store<EngineStoreState>,
  latencyStore: CalibrationLatencyStore,
  pair: RestoredPair,
  basis: OutputClockBasis | undefined,
) => {
  const { devicePairKey, shownNow } = pair;
  const stored = findStored(latencyStore, devicePairKey, store.get(), basis);
  const kept = latencyStore.findLatest(devicePairKey) !== undefined;
  store.update((state) => {
    const samePair = state.latencyDevicePairKey === devicePairKey;
    state.latencyDevicePairKey = devicePairKey;
    state.latencyUnheard =
      !stored && kept && (shownNow || state.latencyUnheard);
    if (stored) {
      state.latencyCorrectionFrameCount = stored.latencyCorrectionFrameCount;
      state.outputCorrectionFrameCount = stored.outputCorrectionFrameCount;
      state.correctedOutputLatencyFrameCount = stored.outputLatencyFrameCount;
      state.correctedOutputProcessed = stored.processed ?? false;
      state.latencySource = stored.source;
      state.latencyConfirmed = stored.confirmed ?? false;
    } else {
      clearCorrection(state);
    }
    if (!samePair || state.heardClick?.sure !== false) {
      state.heardClick = readHeardClick(stored);
    }
  });
};

const hasHiddenInputs = (devices: AudioDevice[]) =>
  devices.some(
    (device) => device.kind === 'audioinput' && device.deviceId === '',
  );

export type LatencyCorrection = {
  restore: (devicePairKey: string) => void;
  saveMeasured: (
    latencyFrameCount: number,
    roundTripFrameCount?: number,
  ) => void;
  saveOutputLatency: (outputLatencyFrameCount: number) => void;
  hearUnsurely: (latencyFrameCount: number) => void;
  forget: () => void;
  recheck: () => Promise<void>;
};

export type CreateLatencyCorrectionOptions = {
  engine: EngineKind;
  outputClockBasis?: OutputClockBasis;
  sampleRate: number;
  store: Store<EngineStoreState>;
  sendLatency: () => void;
  wakeOutput: () => Promise<boolean>;
};

export const createLatencyCorrection = (
  options: CreateLatencyCorrectionOptions,
): LatencyCorrection => {
  const { engine, outputClockBasis, sampleRate, store } = options;
  const { sendLatency, wakeOutput } = options;
  const toleranceFrameCount = Math.round(routeToleranceSeconds * sampleRate);
  const latencyStore = createCalibrationLatencyStore(
    toleranceFrameCount,
    engine,
  );

  const doubt = createDelayDoubt(store);
  settleUnheardDelay(store);
  let shownPairKey: string | undefined = undefined;

  const restore = (devicePairKey: string) => {
    doubt.end();
    const lastDevicePairKey = hasHiddenInputs(store.get().audioDevices)
      ? latencyStore.getLastDevicePairKey()
      : undefined;
    const restoredPairKey = lastDevicePairKey ?? devicePairKey;
    const shownNow = restoredPairKey !== shownPairKey;
    shownPairKey = restoredPairKey;
    restoreLatencyState(
      store,
      latencyStore,
      { devicePairKey: restoredPairKey, shownNow },
      outputClockBasis,
    );
    sendLatency();
  };

  const isConfirmedBy = (latencyFrameCount: number) => {
    const state = store.get();
    const kept = getRecordingLatencyFrameCount(state);
    return (
      state.latencySource === 'calibrated' &&
      isSameRecordingLatency(latencyFrameCount, kept, sampleRate)
    );
  };

  const letGo = () => {
    store.update(clearCorrection);
    const { latencyDevicePairKey } = store.get();
    if (latencyDevicePairKey === undefined) {
      sendLatency();
    } else {
      restore(latencyDevicePairKey);
    }
  };

  const save = (
    found: Pick<
      StoredLatency,
      | 'latencyCorrectionFrameCount'
      | 'outputCorrectionFrameCount'
      | 'source'
      | 'confirmed'
      | 'heardGapFrameCount'
    >,
  ) => {
    doubt.end();
    const state = store.get();
    store.update((draft) => {
      draft.latencyUnheard = false;
      draft.latencyCorrectionFrameCount = found.latencyCorrectionFrameCount;
      draft.outputCorrectionFrameCount = found.outputCorrectionFrameCount;
      draft.correctedOutputLatencyFrameCount = draft.outputLatencyFrameCount;
      draft.correctedOutputProcessed = draft.outputProcessed;
      draft.latencySource = found.source;
      draft.latencyConfirmed = found.confirmed ?? false;
    });
    sendLatency();
    if (state.latencyDevicePairKey !== undefined) {
      latencyStore.set(state.latencyDevicePairKey, {
        ...found,
        outputLatencyFrameCount: state.outputLatencyFrameCount,
        ...(state.outputProcessed ? { processed: true } : {}),
      });
    }
  };

  const hear = (heardClick: HeardClick | undefined) => {
    store.update((state) => {
      state.heardClick = heardClick;
    });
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
    (state) => `${state.outputLatencyFrameCount} ${state.outputProcessed}`,
    () => {
      const state = store.get();
      const { latencyDevicePairKey } = state;
      const corrected = state.correctedOutputLatencyFrameCount;
      if (corrected === undefined) {
        if (latencyDevicePairKey !== undefined) {
          restore(latencyDevicePairKey);
        }
        return;
      }
      const processed = state.correctedOutputProcessed ?? false;
      const isSame = isSameLatencyRoute(
        {
          outputLatencyFrameCount: state.outputLatencyFrameCount,
          processed: state.outputProcessed,
        },
        { outputLatencyFrameCount: corrected, processed },
        toleranceFrameCount,
      );
      if (isSame) {
        doubt.end();
        return;
      }
      const other =
        latencyDevicePairKey !== undefined &&
        findStored(latencyStore, latencyDevicePairKey, state, outputClockBasis);
      if (other || state.outputProcessed !== processed) {
        letGo();
      } else {
        doubt.begin(letGo);
      }
    },
  );

  return {
    forget: () => {
      const { latencyDevicePairKey } = store.get();
      if (latencyDevicePairKey !== undefined) {
        latencyStore.forget(latencyDevicePairKey);
      }
      store.update((state) => {
        state.calibrationSkippedPairKeys =
          state.calibrationSkippedPairKeys.filter(
            (skipped) => skipped !== latencyDevicePairKey,
          );
        state.sungTake = undefined;
        state.takeShift = undefined;
        state.heardTake = undefined;
        state.heardClick = undefined;
      });
      letGo();
    },
    hearUnsurely: (latencyFrameCount) => {
      hear({
        gapFrameCount:
          Math.round(latencyFrameCount) -
          getRecordingLatencyFrameCount(store.get()),
        sure: false,
        recorded: true,
      });
    },
    recheck: async () => {
      const { latencySource, latencyDevicePairKey } = store.get();
      if (
        latencySource === 'estimated' &&
        latencyDevicePairKey !== undefined &&
        latencyStore.findLatest(latencyDevicePairKey)
      ) {
        await recheckDelay(store, wakeOutput);
      }
    },
    restore,
    saveMeasured: (latencyFrameCount, roundTripFrameCount) => {
      const state = store.get();
      const source = 'calibrated';
      const confirmed = isConfirmedBy(latencyFrameCount) || undefined;
      save(
        roundTripFrameCount === undefined
          ? {
              latencyCorrectionFrameCount:
                latencyFrameCount -
                getInputLatencyFrameCount(state) -
                getOutputLatencyFrameCount(state),
              outputCorrectionFrameCount: readKeptOutputCorrection(
                state,
                outputClockBasis,
              ),
              source,
              confirmed,
            }
          : {
              latencyCorrectionFrameCount: 0,
              outputCorrectionFrameCount:
                latencyFrameCount - roundTripFrameCount,
              source,
              confirmed,
            },
      );
      hear({ gapFrameCount: 0, sure: true, recorded: true });
    },
    saveOutputLatency: (outputLatencyFrameCount) => {
      const state = store.get();
      const { heardClick } = state;
      const laid = heardClick && {
        ...heardClick,
        gapFrameCount:
          heardClick.gapFrameCount -
          outputLatencyFrameCount +
          getOutputLatencyFrameCount(state),
      };
      const heardGapFrameCount = laid?.sure ? laid.gapFrameCount : undefined;
      save({
        latencyCorrectionFrameCount: state.latencyCorrectionFrameCount,
        outputCorrectionFrameCount:
          outputLatencyFrameCount - state.outputLatencyFrameCount,
        source: heardGapFrameCount === 0 ? 'calibrated' : 'manual',
        heardGapFrameCount,
      });
      hear(laid);
    },
  };
};
