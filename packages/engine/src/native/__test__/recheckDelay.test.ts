import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../../audioSession/engineAudioSession.js';
import { createEngineCalibration } from '../../calibration/index.js';
import { type StoredLatency } from '../../calibration/storage.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type EnginePlayer } from '../../player/index.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { getCalibrationNeeded } from '../../state.js';
import { createNativeOutputClock } from '../outputClock.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const sampleRate = 48_000;
const bluetoothDelay = 9_363;
const speakerDelay = 1_053;
const settlesAfterMs = 400;
const calibrated = (outputLatencyFrameCount: number): StoredLatency[] => [
  {
    outputLatencyFrameCount,
    latencyCorrectionFrameCount: 0,
    outputCorrectionFrameCount: 65,
    source: 'calibrated',
  },
];

const createStage = (openOutput: () => Promise<number>) => {
  const kept = {
    bluetooth: calibrated(bluetoothDelay),
    speaker: calibrated(speakerDelay),
  };
  const storage = new Map([
    ['musetric.calibration.native.latencyByDevicePair', JSON.stringify(kept)],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const store = createStore({ ...initialEngineState, outputRunning: true });
  const open = new Set<EngineMicrophone>();
  const audioSession = fake<EngineAudioSession>({
    enumerateDevices: async () => Promise.resolve([]),
    openMicrophone: async () => {
      const delay = await openOutput();
      const microphone = fake<EngineMicrophone>({});
      open.add(microphone);
      setTimeout(() => {
        if (open.has(microphone)) {
          store.update((state) => {
            state.outputLatencyFrameCount = delay;
          });
        }
      }, settlesAfterMs);
      return microphone;
    },
    closeMicrophone: (microphone: EngineMicrophone) => {
      open.delete(microphone);
    },
  });
  const calibration = createEngineCalibration({
    engine: 'native',
    sampleRate,
    route: createStageRoute({ store, audioSession }),
    outputClock: createNativeOutputClock(sampleRate),
    audioSession,
    store,
    getPlayer: () => fake<EnginePlayer>({ sendLatency: () => undefined }),
  });
  store.update((state) => {
    state.outputLatencyFrameCount = bluetoothDelay;
    state.latencyDevicePairKey = 'bluetooth';
  });
  return {
    needsCalibration: () => getCalibrationNeeded(store.get()),
    leaveForSpeaker: () => {
      store.update((state) => {
        state.latencyDevicePairKey = 'speaker';
      });
    },
    recheck: async () => {
      const rechecked = calibration.recheckDelay();
      await vi.advanceTimersByTimeAsync(3_000);
      await rechecked;
    },
    openMicrophones: () => open.size,
  };
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a Record after the output changed while the native engine rests', () => {
  it.each([0, 1_000, 3_000, 6_000, 10_000])(
    'finds the calibration of the new output, %d ms later',
    async (passed) => {
      const stage = createStage(async () => Promise.resolve(speakerDelay));
      expect(stage.needsCalibration()).toBe(false);
      stage.leaveForSpeaker();
      await vi.advanceTimersByTimeAsync(passed);

      await stage.recheck();

      expect(stage.needsCalibration()).toBe(false);
      expect(stage.openMicrophones()).toBe(0);
    },
  );

  it.each<[string, () => Promise<number>]>([
    [
      'tells a delay it was not calibrated with',
      async () => Promise.resolve(5_000),
    ],
    ['does not open', async () => Promise.reject(new Error('it is gone'))],
  ])('asks for a calibration when the output %s', async (_, openOutput) => {
    vi.spyOn(console, 'error').mockReturnValue();
    const stage = createStage(openOutput);
    stage.leaveForSpeaker();

    await stage.recheck();

    expect(stage.needsCalibration()).toBe(true);
    expect(stage.openMicrophones()).toBe(0);
  });
});
