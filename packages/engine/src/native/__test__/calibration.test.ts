import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../../audioSession/engineAudioSession.js';
import { createEngineCalibration } from '../../calibration/index.js';
import { measureRecordingLatency } from '../../calibration/measurement.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type EnginePlayer } from '../../player/index.js';
import { getRecordingLatencyFrameCount } from '../../state.js';
import {
  type NativeBridge,
  type NativeEvent,
  readNativeEvent,
} from '../bridge.js';
import { createNativeCalibration } from '../calibration.js';
import { createNativeEngineAudioSession } from '../microphone.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const sampleRate = 48_000;
const microphone: EngineMicrophone = {
  getSettings: () => ({}),
  getMeasuredInputLatency: () => undefined,
  whenInputLatencyMeasured: async () => Promise.resolve(),
  exactRoundTripLatency: 0.1,
  createSource: () => {
    throw new Error('The native engine hears its microphone itself');
  },
};
const peak = { clickFrame: 0, onsetFrame: 5232, peakValue: 1, noiseValue: 0 };
const level = { clickIndex: 0, level: 0.5, quiet: 0.01 };

const createStage = (clickCount = 5, refusal?: Error) => {
  const listeners = new Set<(event: NativeEvent) => void>();
  const asked: unknown[] = [];
  const ask = (name: string) => async (value?: unknown) => {
    asked.push([name, value]);
    return Promise.resolve();
  };
  const audio = createNativeCalibration(
    fake<NativeBridge>({
      listen: (listener: (event: NativeEvent) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      watchInputLevel: ask('watchInputLevel'),
      stopCalibration: ask('stopCalibration'),
      calibrate: async (searchOffsetFrames: number) => {
        asked.push(['calibrate', searchOffsetFrames]);
        return refusal
          ? Promise.reject(refusal)
          : Promise.resolve({ clickCount, seconds: 5.35 });
      },
    }),
  );
  const heard: unknown[] = [];
  const stop = Promise.withResolvers<void>();
  return {
    audio,
    asked,
    heard,
    listening: () => listeners.size,
    post: (event: NativeEvent) => {
      for (const listener of listeners) {
        listener(event);
      }
    },
    measure: async () =>
      measureRecordingLatency({
        audio,
        sampleRate,
        microphone,
        onLevel: (message) => heard.push(['level', message.level]),
        onHeard: (message) => heard.push(['heard', message.verdict]),
        onClosed: (message) => heard.push(['closed', message.verdict]),
        stop: stop.promise,
      }),
    stop: () => {
      stop.resolve();
    },
  };
};

describe('a calibration through the native engine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('is judged by what the engine says of its clicks', async () => {
    const stage = createStage();
    const measuring = stage.measure();
    await vi.advanceTimersByTimeAsync(1);
    expect(stage.asked).toEqual([['calibrate', 2400]]);

    const click = { clickIndex: 0, peak, verdict: 'clear' as const };
    const notices = [
      { kind: 'level' as const, ...level },
      { kind: 'heard' as const, ...click },
      { kind: 'closed' as const, ...click },
      {
        kind: 'done' as const,
        verdicts: ['clear' as const],
        outcome: {
          kind: 'measured' as const,
          latencyFrameCount: 5232,
          measuredLatencyFrameCounts: [5232],
        },
      },
    ];
    for (const notice of notices) {
      stage.post({ type: 'calibration', notice });
    }

    await expect(measuring).resolves.toEqual({
      kind: 'measured',
      verdicts: ['clear'],
      latencyFrameCount: 5232,
      measuredLatencyFrameCounts: [5232],
      roundTripFrameCount: 4800,
    });
    expect(stage.heard).toEqual([
      ['level', 0.5],
      ['heard', 'clear'],
      ['closed', 'clear'],
    ]);
    expect(stage.asked.at(-1)).toEqual(['stopCalibration', undefined]);
    expect(stage.listening()).toBe(0);
  });

  it('stops its clicks at once when it is stopped', async () => {
    const stage = createStage();
    const measuring = stage.measure();
    await vi.advanceTimersByTimeAsync(1000);
    stage.stop();
    await expect(measuring).resolves.toEqual({ kind: 'stopped', verdicts: [] });
    expect(stage.asked.at(-1)).toEqual(['stopCalibration', undefined]);
    expect(stage.listening()).toBe(0);
  });

  it('is silent when the engine does not end it', async () => {
    const stage = createStage();
    const measuring = stage.measure();
    await vi.advanceTimersByTimeAsync(6100);
    expect(stage.asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    await expect(measuring).resolves.toEqual({ kind: 'silent', verdicts: [] });
    expect(stage.asked.at(-1)).toEqual(['stopCalibration', undefined]);
  });

  it('fails for the reason the engine names', async () => {
    const stage = createStage();
    const measuring = stage.measure();
    const reason = "the native engine's audio thread failed";
    const failed = expect(measuring).rejects.toThrow(reason);
    await vi.advanceTimersByTimeAsync(1);
    stage.post({ type: 'calibration', notice: { kind: 'failed', reason } });
    await failed;
    expect(stage.listening()).toBe(0);
  });

  it('leaves nothing behind when the engine refuses it', async () => {
    const stage = createStage(5, new Error('no microphone is open'));
    await expect(stage.measure()).rejects.toThrow('no microphone is open');
    expect(stage.listening()).toBe(0);
  });

  it('is stopped when the engine plays another count of clicks', async () => {
    const stage = createStage(4);
    await expect(stage.measure()).rejects.toThrow('plays 4 clicks');
    expect(stage.asked.at(-1)).toEqual(['stopCalibration', undefined]);
  });

  it('watches the level only while it is asked to', () => {
    const stage = createStage();
    const levels: number[] = [];
    const unwatch = stage.audio.watchLevel(microphone, (value) => {
      levels.push(value);
    });
    stage.post({ type: 'inputLevel', level: 0.25 });
    unwatch();
    stage.post({ type: 'inputLevel', level: 0.5 });
    expect(levels).toEqual([0.25]);
    expect(stage.asked).toEqual([
      ['watchInputLevel', true],
      ['watchInputLevel', false],
    ]);
  });
});

const clicks = Array.from({ length: 5 }, () => 'clear' as const);

type DialogEngine = {
  refusedOpenings?: number[];
  losesEach?: boolean;
};

const openDialog = (engine: DialogEngine = {}) => {
  const { refusedOpenings = [], losesEach = false } = engine;
  const listeners = new Set<(event: NativeEvent) => void>();
  const asked: number[] = [];
  const watched: boolean[] = [];
  let openings = 0;
  const post = (event: unknown) => {
    const read = readNativeEvent(event);
    for (const listener of listeners) {
      listener(read);
    }
  };
  const bridge = fake<NativeBridge>({
    listen: (listener: (event: NativeEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    openMicrophone: async () => {
      openings += 1;
      const number = openings;
      if (refusedOpenings.includes(number)) {
        return Promise.reject(new Error('the device is gone'));
      }
      if (losesEach) {
        setTimeout(() => {
          const reason = 'it gave no sound for 3 s';
          post({ type: 'microphoneLost', microphone: number, reason });
        }, 0);
      }
      return Promise.resolve({
        microphone: number,
        deviceId: '7',
        latencyFrames: 8640,
      });
    },
    closeMicrophone: async () => Promise.resolve(),
    watchInputLevel: async (watching: boolean) => {
      watched.push(watching);
      return Promise.resolve();
    },
    calibrate: async (searchOffsetFrames: number) => {
      asked.push(searchOffsetFrames);
      return Promise.resolve({ clickCount: 5, seconds: 5.35 });
    },
    stopCalibration: async () => Promise.resolve(),
  });
  const system = fake<EngineAudioSession>({
    prepareNativeInput: async () => Promise.resolve({}),
    enumerateDevices: async () => Promise.resolve([]),
    subscribeDevices: () => () => undefined,
    readMicrophoneDenial: () => undefined,
  });
  const store = createStore(initialEngineState);
  const calibration = createEngineCalibration({
    engine: 'native',
    sampleRate,
    audio: createNativeCalibration(bridge),
    audioOutput: fake<EngineAudioOutput>({
      supportsDeviceSelection: false,
      setDeviceId: async () => Promise.resolve(),
    }),
    outputClock: fake<EngineOutputClock>({
      wake: async () => Promise.resolve(),
      whenSettled: async () => Promise.resolve(),
    }),
    audioSession: createNativeEngineAudioSession(system, bridge, sampleRate),
    store,
    getPlayer: () =>
      fake<EnginePlayer>({
        sendLatency: () => undefined,
        stop: async () => Promise.resolve(),
      }),
  });
  return {
    calibration,
    store,
    post,
    asked,
    watched,
    openings: () => openings,
  };
};

const nextTask = async () =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

const measured = {
  kind: 'done',
  verdicts: clicks,
  outcome: {
    kind: 'measured',
    latencyFrameCount: 9091,
    measuredLatencyFrameCounts: [9091, 9091, 9091],
  },
  roundTripFrameCount: 8640,
};

describe('a calibration of the native engine in the dialog', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', {
      getItem: () => undefined,
      setItem: () => undefined,
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('saves its latency against the round trip its clicks were heard through', async () => {
    const { calibration, store, post, asked } = openDialog();
    const close = calibration.openPreview();
    await vi.waitFor(() => {
      expect(store.get().timedRoundTripFrameCount).toBe(8640);
    });

    const calibrating = calibration.calibrate();
    await vi.waitFor(() => {
      expect(asked).toEqual([6240]);
    });
    post({ type: 'roundTrip', microphone: 1, latencyFrames: 16_640 });
    await nextTask();
    post({ type: 'calibration', notice: measured });

    await expect(calibrating).resolves.toBe(true);
    const state = store.get();
    expect(state.timedRoundTripFrameCount).toBe(16_640);
    expect(state.outputCorrectionFrameCount).toBe(9091 - 8640);
    expect(getRecordingLatencyFrameCount(state)).toBe(9091 - 8640 + 16_640);
    close();
  });

  it('ends as an output that plays later when its round trip moves during the clicks', async () => {
    const { calibration, store, post, asked } = openDialog();
    const close = calibration.openPreview();
    await vi.waitFor(() => {
      expect(store.get().timedRoundTripFrameCount).toBe(8640);
    });

    const calibrating = calibration.calibrate();
    await vi.waitFor(() => {
      expect(asked).toEqual([6240]);
    });
    post({ type: 'roundTrip', microphone: 1, latencyFrames: 16_640 });
    await nextTask();
    const reason =
      'the microphone hears farther behind the song than when the calibration began';
    post({ type: 'calibration', notice: { kind: 'failed', reason } });

    await expect(calibrating).resolves.toBe(false);
    const state = store.get();
    expect(state.calibrationError).toBe('outputLagGrew');
    expect(state.latencySource).toBe('estimated');
    close();
  });

  it('opens a microphone again when the engine lost the one it heard', async () => {
    const { calibration, store, post, watched } = openDialog();
    const close = calibration.openPreview();
    await vi.waitFor(() => {
      expect(watched).toEqual([true]);
    });

    post({ type: 'microphoneLost', microphone: 7, reason: 'an older one' });
    post({ type: 'microphoneLost', microphone: 1, reason: 'it was unplugged' });

    await vi.waitFor(() => {
      expect(watched).toEqual([true, false, true]);
    });
    expect(store.get().calibrationError).toBeUndefined();
    close();
  });

  it('shows that the microphone is gone when it can open none again', async () => {
    const { calibration, store, post, watched } = openDialog({
      refusedOpenings: [2],
    });
    const close = calibration.openPreview();
    await vi.waitFor(() => {
      expect(watched).toEqual([true]);
    });

    post({ type: 'microphoneLost', microphone: 1, reason: 'it was unplugged' });

    await vi.waitFor(() => {
      expect(store.get().calibrationError).toBe('preview');
    });
    expect(watched).toEqual([true, false]);
    close();
  });

  it('shows that the microphone is gone when the one it opened again is lost too', async () => {
    const { calibration, store, openings } = openDialog({ losesEach: true });
    const close = calibration.openPreview();

    await vi.waitFor(() => {
      expect(store.get().calibrationError).toBe('preview');
    });
    await nextTask();
    expect(openings()).toBe(2);
    expect(store.get().inputLevel).toBe(0);
    close();
  });

  it('ends a calibration whose microphone the engine lost as a microphone that could not be used', async () => {
    const { calibration, store, post, asked } = openDialog();
    const close = calibration.openPreview();
    await vi.waitFor(() => {
      expect(store.get().timedRoundTripFrameCount).toBe(8640);
    });

    const calibrating = calibration.calibrate();
    await vi.waitFor(() => {
      expect(asked).toEqual([6240]);
    });
    post({ type: 'microphoneLost', microphone: 1, reason: 'it was unplugged' });

    await expect(calibrating).resolves.toBe(false);
    expect(store.get().calibrationError).toBe('calibration');
    close();
  });
});
