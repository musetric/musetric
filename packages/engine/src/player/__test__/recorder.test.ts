import {
  type AudioDevice,
  type AudioDeviceKind,
  getRecordingLatencyDevicePairKey,
} from '@musetric/audio/recording';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe('engine recorder', () => {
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
