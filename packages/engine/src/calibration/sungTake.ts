import { type Store } from '../common/store.js';
import {
  type EngineState,
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
} from '../state.js';
import { isSameRecordingLatency } from './limits.js';

export type SungTake = {
  takeId: string;
  devicePairKey?: string;
  latencyFrameCount: number;
  tempoRatio: number;
};

export const readSungTake = (state: EngineState, takeId: string): SungTake => ({
  takeId,
  devicePairKey: state.latencyDevicePairKey,
  latencyFrameCount: getRecordingLatencyFrameCount(state),
  tempoRatio: state.tempoRatio,
});

const readLaterFrames = (state: EngineState, take: SungTake) =>
  state.latencyDevicePairKey === take.devicePairKey
    ? getRecordingLatencyFrameCount(state) - take.latencyFrameCount
    : undefined;

export const isSungSteadily = (
  state: EngineState,
  take: SungTake,
  sampleRate: number,
): boolean => {
  const later = readLaterFrames(state, take);
  return later !== undefined && isSameRecordingLatency(later, 0, sampleRate);
};

type StartedTake = {
  takeId: string;
  pass?: object;
};

type FinishTake = () => Promise<void>;

export const watchSungTake = (
  store: Store<EngineState>,
  sampleRate: number,
  started: StartedTake,
): ((finish: FinishTake) => FinishTake) => {
  const take = readSungTake(store.get(), started.takeId);
  const keep = () => {
    const steady = isSungSteadily(store.get(), take, sampleRate);
    store.update((state) => {
      state.sungTake = steady ? take : undefined;
    });
  };
  return (finish) =>
    started.pass
      ? finish
      : async () => {
          await finish();
          keep();
        };
};

export const getSungTakeLaterSeconds = (
  state: EngineState,
  sampleRate: number,
): number | undefined => {
  const later = state.sungTake && readLaterFrames(state, state.sungTake);
  if (later === undefined) {
    return undefined;
  }
  return isSameRecordingLatency(later, 0, sampleRate) ? 0 : later / sampleRate;
};

export const getSungTakeMove = (state: EngineState): number | undefined => {
  const { sungTake } = state;
  const later = sungTake && readLaterFrames(state, sungTake);
  if (!sungTake || later === undefined) {
    return undefined;
  }
  return Math.round(-later * sungTake.tempoRatio);
};

export const getFittingOutputLatency = (
  state: EngineState,
  sampleRate: number,
): number | undefined => {
  const { sungTake, takeShift } = state;
  const later = sungTake && readLaterFrames(state, sungTake);
  if (later === undefined || takeShift?.lateSeconds === undefined) {
    return undefined;
  }
  return takeShift.takeId === sungTake?.takeId
    ? getOutputLatencyFrameCount(state) -
        later +
        takeShift.lateSeconds * sampleRate
    : undefined;
};
