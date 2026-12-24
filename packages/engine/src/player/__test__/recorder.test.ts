import {
  type AudioDevice,
  type AudioDeviceKind,
  getRecordingLatencyDevicePairKey,
} from '@musetric/audio/recording';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type NativeBridge } from '../../native/bridge.js';
import { createNativeInput } from '../../native/input.js';
import { type AudioThreadInput } from '../input.js';
import { createRecorderHarness } from './recorderHarness.js';

const createDevice = (kind: AudioDeviceKind, name: string): AudioDevice => ({
  kind,
  deviceId: name,
  groupId: name,
  label: name,
});

const builtIn = createDevice('audioinput', 'Built-in Microphone');
const speakers = createDevice('audiooutput', 'Speakers');
const headphones = createDevice('audiooutput', 'Headphones');

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const createMovingHarness = (firstHeardId: string) => {
  const heardIds = [firstHeardId];
  const log: string[] = [];
  let output = speakers;
  const playback = { readPlaying: () => true };
  const harness = createRecorderHarness(playback, (microphone) => ({
    enumerateDevices: async () => Promise.resolve([builtIn, output]),
    openMicrophone: async () => {
      log.push('opened');
      const deviceId = heardIds.shift() ?? builtIn.deviceId;
      const getSettings = () => ({ deviceId });
      return Promise.resolve({ ...microphone, getSettings });
    },
    closeMicrophone: () => {
      log.push('closed');
      output = headphones;
    },
  }));
  return { ...harness, log };
};

afterEach(() => {
  vi.useRealTimers();
});

const delayedGain = () => {
  const ready = Promise.withResolvers<void>();
  const startTake = vi.fn<AudioThreadInput['startTake']>(async () =>
    Promise.resolve(async () => Promise.resolve()),
  );
  const disconnect = vi.fn();
  const connect = vi.fn<AudioThreadInput['connect']>(() => ({
    ready: ready.promise,
    setGain: vi.fn(),
    disconnect,
  }));
  const harness = createRecorderHarness(
    { readPlaying: () => true },
    undefined,
    {
      connect,
      startTake,
    },
  );
  const record = async () =>
    harness.recorder.record({
      projectId: 1,
      takeId: 'first',
      startPlayback: false,
    });
  return { ready, startTake, connect, disconnect, harness, record };
};

describe('engine recorder', () => {
  it('writes the same headroom-adjusted gain and piece gain in the browser', async () => {
    const harness = createRecorderHarness({ readPlaying: () => true });
    harness.store.update((state) => {
      state.voiceLevel.gainDb = 19.6;
    });
    expect(
      await harness.recorder.record({
        projectId: 1,
        takeId: 'first',
        startPlayback: false,
      }),
    ).toBe(true);
    expect(harness.inputGains).toHaveLength(1);
    expect(harness.inputGains[0]).toBeCloseTo(10 ** (7.6 / 20));
    expect(harness.pieceGains).toEqual([12]);
    await harness.recorder.stop();
  });
  it.each(['stop', 'refuse'] as const)(
    'does not start a native take when gain setup is delayed and then %s',
    async (action) => {
      const ready = Promise.withResolvers<void>();
      const setInputGain = vi.fn(async () => ready.promise);
      const listen = vi.fn();
      const startTake = vi.fn();
      const input = createNativeInput(
        fake<NativeBridge>({ setInputGain, listen, startTake }),
      );
      const harness = createRecorderHarness(
        { readPlaying: () => true },
        undefined,
        input,
      );
      const recording = harness.recorder.record({
        projectId: 1,
        takeId: 'first',
        startPlayback: false,
      });
      await vi.waitFor(() => {
        expect(setInputGain).toHaveBeenCalledOnce();
      });
      expect(listen).not.toHaveBeenCalled();
      expect(startTake).not.toHaveBeenCalled();
      if (action === 'stop') {
        harness.recorder.cancel();
        expect(await recording).toBe(false);
        ready.resolve();
      } else {
        ready.reject(new Error('gain refused'));
        await expect(recording).rejects.toThrow('gain refused');
      }
      await Promise.resolve();
      expect(listen).not.toHaveBeenCalled();
      expect(startTake).not.toHaveBeenCalled();
    },
  );
  it('waits for the calibrated input gain before starting a take', async () => {
    const { ready, startTake, connect, harness, record } = delayedGain();
    harness.store.update((state) => {
      state.voiceLevel.gainDb = 19.6;
    });
    const recording = record();
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledOnce();
    });
    expect(connect.mock.calls[0][1]).toBeCloseTo(10 ** (7.6 / 20));
    expect(startTake).not.toHaveBeenCalled();
    ready.resolve();
    expect(await recording).toBe(true);
    expect(startTake.mock.calls[0][0].gainDb).toBe(12);
    await harness.recorder.stop();
  });

  it('cancels without starting when gain setup is delayed or refused', async () => {
    const { ready, startTake, disconnect, connect, harness, record } =
      delayedGain();
    const recording = record();
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledOnce();
    });
    harness.recorder.cancel();
    expect(await recording).toBe(false);
    ready.reject(new Error('late refusal'));
    await Promise.resolve();
    expect(startTake).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('does not start a take if the input refuses its gain', async () => {
    const { ready, startTake, connect, record } = delayedGain();
    const recording = record();
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledOnce();
    });
    ready.reject(new Error('gain refused'));
    await expect(recording).rejects.toThrow('gain refused');
    expect(startTake).not.toHaveBeenCalled();
  });

  it.each(['microphoneDeviceId', 'audioOutputDeviceId'] as const)(
    'does not start the pending take after %s changes',
    async (device) => {
      const { ready, startTake, connect, harness, record } = delayedGain();
      const recording = record();
      await vi.waitFor(() => {
        expect(connect).toHaveBeenCalledOnce();
      });
      harness.store.update((state) => {
        state[device] = 'another';
      });
      expect(await recording).toBe(false);
      ready.resolve();
      await Promise.resolve();
      expect(startTake).not.toHaveBeenCalled();
    },
  );

  it('does not start a take with a level that changed while preparing it', async () => {
    const { ready, startTake, connect, harness, record } = delayedGain();
    const recording = record();
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledOnce();
    });
    harness.store.update((state) => {
      state.voiceLevel.gainDb = 19.6;
    });
    expect(await recording).toBe(false);
    ready.resolve();
    await Promise.resolve();
    expect(startTake).not.toHaveBeenCalled();
  });

  it('does not start when the resolved default output changes while preparing', async () => {
    const { ready, startTake, connect, harness, record } = delayedGain();
    harness.store.update((state) => {
      state.audioDevices = [speakers, headphones];
    });
    const recording = record();
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledOnce();
    });
    harness.store.update((state) => {
      state.audioDevices = [headphones, speakers];
    });
    expect(await recording).toBe(false);
    ready.resolve();
    await Promise.resolve();
    expect(startTake).not.toHaveBeenCalled();
  });

  it('starts the take during which the browser first shows the devices', async () => {
    const { ready, startTake, connect, harness, record } = delayedGain();
    const hide = (device: AudioDevice) => ({
      ...device,
      deviceId: '',
      groupId: '',
      label: '',
    });
    harness.store.update((state) => {
      state.audioDevices = [hide(builtIn), hide(speakers)];
    });
    const recording = record();
    harness.store.update((state) => {
      state.audioDevices = [builtIn, speakers];
      state.voiceLevel.gainDb = 19.6;
    });
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledOnce();
    });
    expect(connect.mock.calls[0][1]).toBeCloseTo(10 ** (7.6 / 20));
    ready.resolve();
    expect(await recording).toBe(true);
    expect(startTake).toHaveBeenCalledOnce();
    await harness.recorder.stop();
  });

  it('ends a delayed start if the route changes before it returns', async () => {
    const { ready, startTake, connect, harness, record } = delayedGain();
    const opening = Promise.withResolvers<() => Promise<void>>();
    const finish = vi.fn(async () => Promise.resolve());
    startTake.mockImplementationOnce(async () => opening.promise);
    const recording = record();
    await vi.waitFor(() => {
      expect(connect).toHaveBeenCalledOnce();
    });
    ready.resolve();
    await vi.waitFor(() => {
      expect(startTake).toHaveBeenCalledOnce();
    });
    harness.store.update((state) => {
      state.microphoneDeviceId = 'another';
    });
    opening.resolve(finish);
    expect(await recording).toBe(false);
    expect(finish).toHaveBeenCalledOnce();
  });
  it('finishes a take whose worklet never drains', async () => {
    vi.useFakeTimers();
    const harness = createRecorderHarness({
      flushRecording: async () => new Promise(() => undefined),
      readPlaying: () => true,
    });
    await harness.recorder.record({
      projectId: 1,
      takeId: 'first',
      startPlayback: false,
    });
    let stopped = false;
    void harness.recorder.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(5000);

    expect(stopped).toBe(true);
    expect(harness.finished).toEqual([0]);
    await harness.recorder.record({
      projectId: 1,
      takeId: 'second',
      startPlayback: false,
    });
    expect(harness.started()).toBe(2);
  });

  it('stops the song when Stop comes as a try ends by itself', async () => {
    let playing = true;
    const { recorder, store } = createRecorderHarness({
      readPlaying: () => playing,
      stop: async () => {
        playing = false;
        return Promise.resolve(0);
      },
    });
    store.update((state) => {
      state.loopTryPhase = 'armed';
    });
    await recorder.record({
      projectId: 1,
      takeId: 'try',
      startPlayback: false,
      pass: { fromFrame: 0, singFrame: 0, sungFrame: 48000 },
    });
    const stopped = new Promise<void>((resolve) => {
      store.subscribe(
        (state) => state.loopTryPhase,
        (phase) => {
          if (phase === undefined) {
            void recorder.stop().then(resolve);
          }
        },
      );
    });
    recorder.handlePassStarted();
    recorder.handlePassEnded(true);
    await stopped;

    expect(playing).toBe(false);
  });

  it('opens a microphone for every take, so that each has the pair of its own output', async () => {
    const { recorder, store, log } = createMovingHarness(builtIn.deviceId);
    const request = { projectId: 1, startPlayback: false } as const;

    await recorder.record({ ...request, takeId: 'first' });
    expect(store.get().latencyDevicePairKey).toBe(
      getRecordingLatencyDevicePairKey(builtIn, speakers),
    );
    await recorder.stop();
    await recorder.record({ ...request, takeId: 'second' });

    expect(log).toEqual(['opened', 'closed', 'opened']);
    expect(store.get().latencyDevicePairKey).toBe(
      getRecordingLatencyDevicePairKey(builtIn, headphones),
    );
  });

  it('takes the pair of the output that plays once the preferred microphone opened', async () => {
    const { recorder, store, log } = createMovingHarness('Another Microphone');

    await recorder.record({
      projectId: 1,
      takeId: 'first',
      startPlayback: false,
    });

    expect(log).toEqual(['opened', 'closed', 'opened']);
    expect(store.get().latencyDevicePairKey).toBe(
      getRecordingLatencyDevicePairKey(builtIn, headphones),
    );
  });
});
