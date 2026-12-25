import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { createEngineCalibration } from '../../calibration/index.js';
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

const unpreviewed = () => undefined;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const sampleRate = 48_000;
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
    listenHeard: () => () => undefined,
    listenEngineOpened: () => () => undefined,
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
    readMicrophoneRefusal: () => undefined,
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
    audioSession: createNativeEngineAudioSession(
      system,
      bridge,
      sampleRate,
      unpreviewed,
    ),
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
    vi.useRealTimers();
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

  it('has a delay set by hand until it closes', () => {
    const { calibration, store } = openDialog();
    const byHand = () => store.get().delayByHand;
    calibration.setOutputLatencyMs(100);
    expect(byHand()).toBe(false);
    const close = calibration.openPreview();
    calibration.setOutputLatencyMs(200);
    calibration.setOutputLatencyMs(210);
    expect(byHand()).toBe(true);
    close();
    expect(byHand()).toBe(false);
  });

  const unheard = (roundTripFrameCount: number) => ({
    kind: 'done',
    verdicts: clicks.map(() => 'missed'),
    outcome: { kind: 'silent' },
    roundTripFrameCount,
  });

  it('ends as an output that plays later when its clicks were heard behind a round trip that moved before them', async () => {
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
    post({ type: 'calibration', notice: unheard(16_640) });

    await expect(calibrating).resolves.toBe(false);
    expect(store.get().calibrationError).toBe('outputLagGrew');
    close();
  });

  it('keeps the verdict of its clicks when its round trip moves after them', async () => {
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
    post({ type: 'calibration', notice: unheard(8640) });

    await expect(calibrating).resolves.toBe(false);
    expect(store.get().calibrationError).toBe('silent');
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

  it('shows that the microphone is gone when the one it opened again is lost soon', async () => {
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

  it('opens a microphone again when the one it opened again is lost after it worked a while', async () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const { calibration, store, post, watched } = openDialog();
    const close = calibration.openPreview();
    await vi.waitFor(() => {
      expect(watched).toEqual([true]);
    });

    post({ type: 'microphoneLost', microphone: 1, reason: 'a headset came' });
    await vi.waitFor(() => {
      expect(watched).toEqual([true, false, true]);
    });
    vi.advanceTimersByTime(10_000);
    post({ type: 'microphoneLost', microphone: 2, reason: 'it was unplugged' });

    await vi.waitFor(() => {
      expect(watched).toEqual([true, false, true, false, true]);
    });
    expect(store.get().calibrationError).toBeUndefined();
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
