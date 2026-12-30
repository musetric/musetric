import { type AudioDevice } from '@musetric/audio/recording';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../../audioSession/engineAudioSession.js';
import { createStore, type ReadonlyStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type EnginePlayer } from '../../player/index.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { type CalibrationAudio, type CalibrationHandlers } from '../audio.js';
import { createEngineCalibration } from '../index.js';
import { recordingLatencyCalibrationClickCount } from '../schedule.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const latencyKey = 'musetric.calibration.latencyByDevicePair';

const tick = async () =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

const until = async (what: string, holds: () => boolean) => {
  for (let ticks = 0; ticks <= 100; ticks += 1) {
    if (holds()) {
      return;
    }
    await tick();
  }
  throw new Error(`${what} never came`);
};

const output = (deviceId: string, groupId: string): AudioDevice => ({
  deviceId,
  groupId,
  kind: 'audiooutput',
  label: deviceId === 'default' ? 'Default' : deviceId,
});

const createStage = (
  wake = async () => Promise.resolve(),
  whenAnswered = async () => Promise.resolve(),
) => {
  let lost = Promise.withResolvers<string>();
  const microphone: EngineMicrophone = {
    getSettings: () => ({ deviceId: 'microphone' }),
    getMeasuredInputLatency: () => undefined,
    whenInputLatencyMeasured: async () => Promise.resolve(),
    exactRoundTripLatency: 0.18,
    whenLost: async () => lost.promise,
    createSource: () => {
      throw new Error('The calibration of the test hears no audio');
    },
  };
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  let defaultOutput = 'speakers';
  const listeners = new Set<() => void>();
  const devices = (): AudioDevice[] => [
    {
      deviceId: 'microphone',
      groupId: 'microphone',
      kind: 'audioinput',
      label: 'microphone',
    },
    output('default', defaultOutput),
    output('speakers', 'speakers'),
    output('headphones', 'headphones'),
  ];
  let handlers: CalibrationHandlers | undefined = undefined;
  let released = false;
  const audio: CalibrationAudio = {
    watchLevel: () => () => undefined,
    start: async (start) => {
      ({ handlers } = start);
      return Promise.resolve({
        plan: { clickCount: recordingLatencyCalibrationClickCount, seconds: 5 },
        release: () => {
          released = true;
          handlers = undefined;
        },
      });
    },
    startRound: async () => Promise.resolve({ release: () => undefined }),
  };
  const store = createStore(initialEngineState);
  const route = createStageRoute({
    store,
    audioOutput: { supportsDeviceSelection: true },
    audioSession: {
      enumerateDevices: async () => Promise.resolve(devices()),
      subscribeDevices: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  const calibration = createEngineCalibration({
    engine: 'browser',
    sampleRate: 48_000,
    audio,
    route,
    outputClock: fake<EngineOutputClock>({
      wake,
      whenSettled: async () => Promise.resolve(),
    }),
    audioSession: fake<EngineAudioSession>({
      openMicrophone: async () => {
        await whenAnswered();
        lost = Promise.withResolvers<string>();
        return microphone;
      },
      closeMicrophone: () => undefined,
      readMicrophoneRefusal: () => undefined,
    }),
    store,
    getPlayer: () =>
      fake<EnginePlayer>({
        sendLatency: () => undefined,
        stop: async () => Promise.resolve(),
      }),
  });
  route.start(async () => Promise.resolve());
  const open = async () => {
    calibration.openPreview();
    await until('the preview', () => store.get().inputLatencyFrameCount > 0);
  };
  return {
    store,
    open,
    openPreview: calibration.openPreview,
    start: calibration.calibrate,
    stop: calibration.stop,
    clicks: () => handlers !== undefined,
    calibrate: async () => {
      await open();
      const calibrated = calibration.calibrate();
      await until('the clicks', () => handlers !== undefined);
      return { calibrated };
    },
    lose: () => {
      lost.resolve('the headphones were turned off');
    },
    moveRoundTrip: () => {
      microphone.exactRoundTripLatency = 0.35;
    },
    switchOutput: (deviceId: string, told: boolean) => {
      defaultOutput = deviceId;
      if (told) {
        for (const listener of listeners) {
          listener();
        }
      }
    },
    finish: () => {
      handlers?.done({
        verdicts: ['clear'],
        outcome: {
          kind: 'measured',
          latencyFrameCount: 9_600,
          measuredLatencyFrameCounts: [9_600],
        },
      });
    },
    fail: () => {
      handlers?.failed({ message: 'the stream was opened again' });
    },
    released: () => released,
    saved: () => Object.keys(JSON.parse(storage.get(latencyKey) ?? '{}')),
  };
};

const expectBroken = (store: ReadonlyStore<EngineStoreState>) => {
  const { calibrationError, routeStop } = store.get();
  expect(calibrationError).toBeUndefined();
  expect(routeStop).toEqual({ device: 'output', run: 'timing', kept: false });
};

describe('a calibration asked for before its microphone is there', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const askEarly = () => {
    const answer = Promise.withResolvers<void>();
    const ask = vi.fn(async () => answer.promise);
    const stage = createStage(undefined, ask);
    const close = stage.openPreview();
    return { stage, ask, answer, close, calibrated: stage.start() };
  };

  it('begins when the microphone opens', async () => {
    const { stage, ask, answer, calibrated } = askEarly();
    await tick();
    expect(stage.store.get().calibrating).toBe(false);

    answer.resolve();
    await until('the clicks', stage.clicks);
    expect(stage.store.get().calibrating).toBe(true);
    expect(ask).toHaveBeenCalledTimes(1);
    stage.finish();
    await expect(calibrated).resolves.toBe(true);
  });

  it('ends when the microphone does not open', async () => {
    const { stage, answer, calibrated } = askEarly();
    answer.reject(new Error('the device is gone'));

    await expect(calibrated).resolves.toBe(false);
    expect(stage.store.get().calibrationError).toBe('preview');
  });

  it('asks once more for a microphone that did not open', async () => {
    const answer = Promise.withResolvers<void>();
    const ask = vi
      .fn(async () => answer.promise)
      .mockRejectedValueOnce(new Error('another app holds the device'))
      .mockRejectedValueOnce(new Error('another app holds the device'));
    const stage = createStage(undefined, ask);
    stage.openPreview();
    await until(
      'the failure',
      () => stage.store.get().calibrationError === 'preview',
    );
    await expect(stage.start()).resolves.toBe(false);
    expect(stage.store.get().calibrationError).toBe('preview');

    const calibrated = stage.start();
    await tick();
    expect(ask).toHaveBeenCalledTimes(3);
    answer.resolve();
    await until('the clicks', stage.clicks);
    expect(ask).toHaveBeenCalledTimes(3);
    stage.finish();
    await expect(calibrated).resolves.toBe(true);
  });

  it('ends with its window while the question about the microphone stays open', async () => {
    const { stage, answer, close, calibrated } = askEarly();
    close();
    await expect(calibrated).resolves.toBe(false);

    stage.openPreview();
    answer.resolve();
    await until(
      'the next window',
      () => stage.store.get().inputLatencyFrameCount > 0,
    );
    expect(stage.clicks()).toBe(false);
    expect(stage.store.get().calibrationError).toBeUndefined();
  });
});

describe('a calibration that is stopped', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps nothing and says nothing', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.stop();
    await expect(calibrated).resolves.toBe(false);
    expect(stage.released()).toBe(true);
    expect(stage.store.get().calibrating).toBe(false);
    expect(stage.store.get().calibrationError).toBeUndefined();
    expect(stage.saved()).toEqual([]);
  });
});

describe('a calibration whose output changes', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps the delay of an output that stays', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.finish();
    await expect(calibrated).resolves.toBe(true);
    expect(stage.saved()).toEqual([
      'audioinput:microphone|audiooutput:speakers',
    ]);
    expect(stage.store.get().latencySource).toBe('calibrated');
  });

  it('stops at once and keeps nothing', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', true);
    await until('the stop', stage.released);
    stage.finish();
    await expect(calibrated).resolves.toBe(false);
    const state = stage.store.get();
    expectBroken(stage.store);
    expect(state.latencySource).toBe('estimated');
    expect(stage.saved()).toEqual([]);
  });

  it('keeps nothing when the page hears of the change only after the clicks', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', false);
    stage.finish();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });

  it('tells only the change of the output when its round trip moved with it', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', false);
    stage.moveRoundTrip();
    await tick();
    stage.fail();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });

  it('tells only the change of the output when its microphone was lost with it', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', true);
    stage.lose();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });

  it('tells only the change of the output when the clicks failed with it', async () => {
    const stage = createStage();
    const { calibrated } = await stage.calibrate();
    stage.switchOutput('headphones', false);
    stage.fail();
    await expect(calibrated).resolves.toBe(false);
    expectBroken(stage.store);
    expect(stage.saved()).toEqual([]);
  });
});

describe('a calibration whose output does not wake', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('ends, stays ended when the output wakes later, and runs again', async () => {
    const woken = Promise.withResolvers<void>();
    const wakes = [Promise.resolve(), woken.promise];
    const stage = createStage(async () => wakes.shift());
    await stage.open();
    vi.useFakeTimers();

    const first = stage.start();
    await vi.advanceTimersByTimeAsync(12_000);
    expect(stage.store.get().calibrating).toBe(true);
    await vi.advanceTimersByTimeAsync(4_000);
    await expect(first).resolves.toBe(false);
    const ended = stage.store.get();
    expect(ended.calibrating).toBe(false);
    expect(ended.calibrationError).toBe('calibration');
    expect(stage.saved()).toEqual([]);

    woken.resolve();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(stage.clicks()).toBe(false);
    expect(stage.store.get()).toBe(ended);

    const second = stage.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(stage.clicks()).toBe(true);
    stage.finish();
    await expect(second).resolves.toBe(true);
    expect(stage.store.get().latencySource).toBe('calibrated');
  });
});
