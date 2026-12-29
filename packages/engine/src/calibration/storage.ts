import { z } from 'zod';
import { type EngineKind } from '../protocol.cross.js';
import { findLatencyRoute, putLatencyRoute } from './latencyRoutes.cross.js';

const storageKeys: Record<EngineKind, string> = {
  browser: 'musetric.calibration.latencyByDevicePair',
  native: 'musetric.calibration.native.latencyByDevicePair',
};
const lastDevicePairStorageKeys: Record<EngineKind, string> = {
  browser: 'musetric.calibration.lastDevicePair',
  native: 'musetric.calibration.native.lastDevicePair',
};
const maxRouteCount = 4;

const storedLatencySchema = z.object({
  outputLatencyFrameCount: z.number().int(),
  latencyCorrectionFrameCount: z.number().int(),
  outputCorrectionFrameCount: z.number().int().optional(),
  processed: z.boolean().optional(),
  source: z.union([z.literal('manual'), z.literal('calibrated')]),
  confirmed: z.boolean().optional(),
  heardGapFrameCount: z.number().int().optional(),
});

const storedRoutesSchema = z.union([
  z.array(storedLatencySchema),
  storedLatencySchema.transform((value) => [value]),
]);

const storedLatencyMapSchema = z.record(z.string(), storedRoutesSchema);

export type StoredLatency = z.infer<typeof storedLatencySchema>;

const load = (storageKey: string): Partial<Record<string, StoredLatency[]>> => {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) {
      return {};
    }
    const parsed = storedLatencyMapSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch (error) {
    console.error('Failed to load calibration latency store', error);
    return {};
  }
};

const loadLastDevicePairKey = (key: string): string | undefined => {
  try {
    return localStorage.getItem(key) ?? undefined;
  } catch (error) {
    console.error('Failed to load the last calibrated device pair', error);
    return undefined;
  }
};

export type CalibrationLatencyStore = {
  find: (
    devicePairKey: string,
    outputLatencyFrameCount: number,
    processed: boolean,
  ) => StoredLatency | undefined;
  findLatest: (devicePairKey: string) => StoredLatency | undefined;
  set: (devicePairKey: string, value: StoredLatency) => void;
  forgetAll: () => void;
  getLastDevicePairKey: () => string | undefined;
};

export const createCalibrationLatencyStore = (
  routeToleranceFrameCount: number,
  engine: EngineKind,
): CalibrationLatencyStore => {
  const storageKey = storageKeys[engine];
  const lastDevicePairStorageKey = lastDevicePairStorageKeys[engine];
  let entries = load(storageKey);
  let lastDevicePairKey = loadLastDevicePairKey(lastDevicePairStorageKey);
  const routeOptions = {
    toleranceFrameCount: routeToleranceFrameCount,
    maxCount: maxRouteCount,
  };

  const persist = () => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(entries));
      if (lastDevicePairKey === undefined) {
        localStorage.removeItem(lastDevicePairStorageKey);
      } else {
        localStorage.setItem(lastDevicePairStorageKey, lastDevicePairKey);
      }
    } catch (error) {
      console.error('Failed to persist calibration latency store', error);
    }
  };

  return {
    find: (devicePairKey, outputLatencyFrameCount, processed) =>
      findLatencyRoute(
        entries[devicePairKey] ?? [],
        outputLatencyFrameCount,
        processed,
        routeOptions,
      ),
    findLatest: (devicePairKey) => entries[devicePairKey]?.[0],
    set: (devicePairKey, value) => {
      entries[devicePairKey] = putLatencyRoute(
        entries[devicePairKey] ?? [],
        value,
        routeOptions,
      );
      lastDevicePairKey = devicePairKey;
      persist();
    },
    forgetAll: () => {
      entries = {};
      lastDevicePairKey = undefined;
      persist();
    },
    getLastDevicePairKey: () => lastDevicePairKey,
  };
};
