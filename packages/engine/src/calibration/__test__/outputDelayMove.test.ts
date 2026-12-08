import { afterEach, describe, expect, it, vi } from 'vitest';
import { type OutputDelaySource } from '../../audioOutput/outputDelay.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import {
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
} from '../../state.js';
import { createLatencyCorrection } from '../correction.js';
import { type StoredLatency } from '../storage.js';

const latencyKey = 'musetric.calibration.latencyByDevicePair';
const pairKey = 'audioinput:microphone|audiooutput:default';
const byTimestamp = 43;
const speakers = 888;
const headphones = 224;

const calibratedByTimestamp: StoredLatency = {
  outputLatencyFrameCount: byTimestamp,
  latencyCorrectionFrameCount: 0,
  outputCorrectionFrameCount: 857,
  source: 'calibrated',
};

const createStage = (
  outputDelaySource: OutputDelaySource,
  stored: StoredLatency,
) => {
  const storage = new Map([
    [latencyKey, JSON.stringify({ [pairKey]: [stored] })],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const store = createStore(initialEngineState);
  const correction = createLatencyCorrection({
    engine: 'browser',
    outputDelaySource,
    sampleRate: 48_000,
    store,
    sendLatency: () => undefined,
  });
  return {
    correction,
    open: () => {
      store.update((state) => {
        state.latencyDevicePairKey = pairKey;
      });
    },
    hear: (frameCount: number) => {
      store.update((state) => {
        state.outputLatencyFrameCount = frameCount;
      });
    },
    heard: () => getOutputLatencyFrameCount(store.get()),
    recording: () => getRecordingLatencyFrameCount(store.get()),
    saved: (): unknown => {
      const saved: unknown = JSON.parse(storage.get(latencyKey) ?? '{}');
      return saved;
    },
  };
};

describe('a calibration taken on WebKit by the timestamp', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('keeps its heard delay on the output where the clock first reads the latency', () => {
    const stage = createStage('latency', calibratedByTimestamp);
    stage.open();
    stage.hear(speakers);

    expect(stage.heard()).toBe(byTimestamp + 857);
    expect(stage.saved()).toEqual({
      [pairKey]: [
        {
          outputLatencyFrameCount: speakers,
          latencyCorrectionFrameCount: 0,
          outputCorrectionFrameCount: 857 - (speakers - byTimestamp),
          source: 'calibrated',
          outputDelaySource: 'latency',
        },
      ],
    });
  });

  it('moves the same way when the clock reads before the calibration is restored', () => {
    const stage = createStage('latency', calibratedByTimestamp);
    stage.hear(speakers);
    stage.open();

    expect(stage.heard()).toBe(byTimestamp + 857);
  });

  it('follows another output by the difference of their latencies', () => {
    const stage = createStage('latency', calibratedByTimestamp);
    stage.open();
    stage.hear(speakers);
    stage.hear(headphones);

    expect(stage.heard()).toBe(byTimestamp + 857 - (speakers - headphones));
  });

  it('keeps the recording latency of a manual latency', () => {
    const stage = createStage('latency', {
      outputLatencyFrameCount: byTimestamp,
      latencyCorrectionFrameCount: 2000,
      source: 'manual',
    });
    stage.open();
    stage.hear(speakers);

    expect(stage.recording()).toBe(byTimestamp + 2000);
  });

  it('leaves a calibration taken by the output latency as it is', () => {
    const stored: StoredLatency = {
      outputLatencyFrameCount: speakers,
      latencyCorrectionFrameCount: 0,
      outputCorrectionFrameCount: 12,
      source: 'calibrated',
    };
    const stage = createStage('latency', stored);
    stage.open();
    stage.hear(speakers);

    expect(stage.heard()).toBe(speakers + 12);
    expect(stage.saved()).toEqual({ [pairKey]: [stored] });
  });

  it('marks a new calibration with the output latency', () => {
    const stage = createStage('latency', calibratedByTimestamp);
    stage.open();
    stage.hear(speakers);
    stage.correction.save(9600, 'calibrated', 9000);

    expect(stage.saved()).toMatchObject({
      [pairKey]: [{ outputDelaySource: 'latency' }],
    });
  });
});

describe('a calibration taken on Chromium by the timestamp', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stays as it is', () => {
    const stage = createStage('timestamp', calibratedByTimestamp);
    stage.open();
    stage.hear(byTimestamp);
    stage.hear(speakers);

    expect(stage.heard()).toBe(speakers + 857);
    expect(stage.saved()).toEqual({ [pairKey]: [calibratedByTimestamp] });
  });
});
