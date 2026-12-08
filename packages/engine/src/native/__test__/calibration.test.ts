import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EngineMicrophone } from '../../audioSession/engineAudioSession.js';
import { measureRecordingLatency } from '../../calibration/measurement.js';
import { type NativeBridge, type NativeEvent } from '../bridge.js';
import { createNativeCalibration } from '../calibration.js';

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
