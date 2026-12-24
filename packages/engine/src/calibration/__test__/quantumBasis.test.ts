import { afterEach, describe, expect, it, vi } from 'vitest';
import { type OutputClockBasis } from '../../audioOutput/outputClockBasis.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type EngineKind } from '../../protocol.cross.js';
import {
  getOutputLatencyFrameCount,
  getRecordingLatencyFrameCount,
} from '../../state.js';
import { createLatencyCorrection } from '../correction.js';
import { type StoredLatency } from '../storage.js';

const latencyKeys: Record<EngineKind, string> = {
  browser: 'musetric.calibration.latencyByDevicePair',
  native: 'musetric.calibration.native.latencyByDevicePair',
};
const pairKey = 'audioinput:microphone|audiooutput:speakers';
const quantum = 128;
const bluetoothFloor = 8640;

const calibrated = (
  outputLatencyFrameCount: number,
  outputCorrectionFrameCount: number,
): StoredLatency => ({
  outputLatencyFrameCount,
  latencyCorrectionFrameCount: 0,
  outputCorrectionFrameCount,
  source: 'calibrated',
});

const manual: StoredLatency = {
  outputLatencyFrameCount: 888,
  latencyCorrectionFrameCount: 2000,
  source: 'manual',
};

const createStage = (
  basis: OutputClockBasis | undefined,
  routes: StoredLatency[],
  engine: EngineKind = 'browser',
) => {
  const latencyKey = latencyKeys[engine];
  const storage = new Map([
    [latencyKey, JSON.stringify({ [pairKey]: routes })],
  ]);
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const store = createStore(initialEngineState);
  const correction = createLatencyCorrection({
    engine,
    outputClockBasis: basis,
    sampleRate: 48_000,
    store,
    sendLatency: () => undefined,
  });
  return {
    correction,
    open: (floorFrameCount = 0) => {
      store.update((state) => {
        state.outputLatencyFloorFrameCount = floorFrameCount;
        state.latencyDevicePairKey = pairKey;
      });
    },
    hear: (frameCount: number) => {
      store.update((state) => {
        state.outputLatencyFrameCount = frameCount;
      });
    },
    process: (processed: boolean) => {
      store.update((state) => {
        state.outputProcessed = processed;
      });
    },
    time: (roundTripFrameCount: number) => {
      store.update((state) => {
        state.timedRoundTripFrameCount = roundTripFrameCount;
      });
    },
    report: (frameCount: number) => {
      store.update((state) => {
        state.reportedOutputLatencyFrameCount = frameCount;
      });
    },
    state: () => store.get(),
    heard: () => getOutputLatencyFrameCount(store.get()),
    recording: () => getRecordingLatencyFrameCount(store.get()),
    saved: (): unknown => {
      const saved: unknown = JSON.parse(storage.get(latencyKey) ?? '{}');
      return saved;
    },
  };
};

const restoreOnQuantum = (stored: StoredLatency) => {
  const stage = createStage('quantum', [stored]);
  stage.hear(quantum);
  stage.open();
  return {
    heard: stage.heard(),
    recording: stage.recording(),
    outputLatencyFrameCount: stage.state().correctedOutputLatencyFrameCount,
    outputCorrectionFrameCount: stage.state().outputCorrectionFrameCount,
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a calibration restored on WebKit', () => {
  it('hears one delay whether it was taken with the timestamp moving or standing', () => {
    const moving = restoreOnQuantum(calibrated(80, 1274));
    const standing = restoreOnQuantum(calibrated(888, 466));

    expect(moving).toEqual({
      heard: 1354,
      recording: 1354,
      outputLatencyFrameCount: quantum,
      outputCorrectionFrameCount: 1226,
    });
    expect(standing).toEqual(moving);
  });

  it('is the same when it is restored before the clock reads', () => {
    const stage = createStage('quantum', [calibrated(888, 466)]);
    stage.open();
    stage.hear(quantum);

    expect(stage.heard()).toBe(1354);
    expect(stage.state().latencySource).toBe('calibrated');
  });

  it('stays as it is once it is on the quantum, however often it is restored', () => {
    const stored = calibrated(quantum, 1226);
    const stage = createStage('quantum', [stored]);
    stage.hear(quantum);
    stage.open();
    stage.correction.restore(pairKey);
    stage.correction.restore(pairKey);

    expect(restoreOnQuantum(stored)).toEqual(
      restoreOnQuantum(calibrated(80, 1274)),
    );
    expect(stage.heard()).toBe(1354);
    expect(stage.state().outputCorrectionFrameCount).toBe(1226);
    expect(stage.saved()).toEqual({ [pairKey]: [stored] });
  });

  it('finds the calibration of an output stored far from the quantum, as Bluetooth by its latency', () => {
    expect(restoreOnQuantum(calibrated(9000, 300)).heard).toBe(9300);
  });

  it('pins a manual latency with no output correction where its output was heard', () => {
    const stage = createStage('quantum', [manual]);
    stage.hear(quantum);
    stage.open();
    stage.report(224);

    expect(stage.heard()).toBe(888);
    expect(stage.recording()).toBe(888 + 2000);
  });

  it('pins a manual latency under the floor of its output at the floor', () => {
    const stage = createStage('quantum', [manual]);
    stage.hear(quantum);
    stage.open(bluetoothFloor);

    expect(stage.heard()).toBe(bluetoothFloor);
    expect(stage.recording()).toBe(bluetoothFloor + 2000);
  });

  it('leaves a manual latency stored on the quantum with no output correction as it is', () => {
    const stage = createStage('quantum', [
      { ...manual, outputLatencyFrameCount: quantum },
    ]);
    stage.hear(quantum);
    stage.open();
    stage.report(224);

    expect(stage.heard()).toBe(224);
    expect(stage.recording()).toBe(224 + 2000);
  });

  it('takes the latest calibration of a pair whose routes fall on the quantum together', () => {
    const stage = createStage('quantum', [
      calibrated(888, 466),
      calibrated(9000, 300),
    ]);
    stage.hear(quantum);
    stage.open();

    expect(stage.heard()).toBe(1354);
  });

  it('saves a new calibration on the quantum', () => {
    const stage = createStage('quantum', [calibrated(888, 466)]);
    stage.hear(quantum);
    stage.open();
    stage.correction.saveMeasured(9600, 9000);

    expect(stage.saved()).toEqual({ [pairKey]: [calibrated(quantum, 600)] });
  });
});

describe('the output latency of a route with no calibration', () => {
  const estimate = (reported?: number, floor = 0) =>
    getOutputLatencyFrameCount({
      outputLatencyFrameCount: quantum,
      outputLatencyFloorFrameCount: floor,
      reportedOutputLatencyFrameCount: reported,
      outputCorrectionFrameCount: undefined,
    });

  it('is the largest of the quantum, the floor and the latency the output reports', () => {
    expect(estimate()).toBe(quantum);
    expect(estimate(64)).toBe(quantum);
    expect(estimate(224)).toBe(224);
    expect(estimate(224, bluetoothFloor)).toBe(bluetoothFloor);
    expect(estimate(9600, bluetoothFloor)).toBe(9600);
  });

  it('gives way to a calibration whatever the output reports', () => {
    expect(
      getOutputLatencyFrameCount({
        outputLatencyFrameCount: quantum,
        outputLatencyFloorFrameCount: 0,
        reportedOutputLatencyFrameCount: 9600,
        outputCorrectionFrameCount: 1226,
      }),
    ).toBe(1354);
  });
});

describe.each<[string, OutputClockBasis | undefined, EngineKind]>([
  ['Chromium', 'timestamp', 'browser'],
  ['the native engine', undefined, 'native'],
])('a calibration on %s', (_, basis, engine) => {
  it('is found by the output latency the clock reads and kept as it is', () => {
    const stored = calibrated(43, 857);
    const stage = createStage(basis, [stored], engine);
    stage.hear(43);
    stage.open();
    expect(stage.heard()).toBe(900);

    stage.hear(888);
    expect(stage.heard()).toBe(888 + 857);
    expect(stage.saved()).toEqual({ [pairKey]: [stored] });
  });

  it('is not found on an output far from it', () => {
    const stage = createStage(basis, [calibrated(9000, 300)], engine);
    stage.hear(quantum);
    stage.open();

    expect(stage.state().latencySource).toBe('estimated');
  });

  it('is dropped when the output turns to a route 60 ms slower', () => {
    const stage = createStage(basis, [calibrated(1440, 300)], engine);
    stage.hear(1440);
    stage.open();
    expect(stage.heard()).toBe(1440 + 300);

    stage.hear(1440 + 2880);
    expect(stage.state().latencySource).toBe('estimated');
    expect(stage.heard()).toBe(1440 + 2880);
  });
});

describe('a calibration of the native engine on an output that its processing delays', () => {
  it('is not taken from the same output without its processing, whose clock reads the same', () => {
    const stage = createStage(undefined, [calibrated(1536, 7296)], 'native');
    stage.hear(1536);
    stage.process(true);
    stage.open();

    expect(stage.state().latencySource).toBe('estimated');
    expect(stage.heard()).toBe(1536);
  });

  it('is saved apart from the calibration without the processing and found again by it', () => {
    const raw = calibrated(1536, 7296);
    const stage = createStage(undefined, [raw], 'native');
    stage.hear(1536);
    stage.process(true);
    stage.open();
    stage.correction.saveMeasured(2000 + 10_128, 2000);
    const processed = { ...calibrated(1536, 10_128), processed: true };
    expect(stage.saved()).toEqual({ [pairKey]: [processed, raw] });

    stage.process(false);
    expect(stage.heard()).toBe(1536 + 7296);
    stage.process(true);
    expect(stage.heard()).toBe(1536 + 10_128);
  });

  it('is found when the output opens with a delay of more than a burst of 1922 frames from it', () => {
    const stored = { ...calibrated(8409, 3220), processed: true };
    const stage = createStage(undefined, [stored], 'native');
    stage.process(true);
    stage.hear(10_797);
    stage.open();

    expect(stage.state().latencySource).toBe('calibrated');
    expect(stage.heard()).toBe(10_797 + 3220);
  });

  it('stays when the delay moves by more than a burst while the song plays', () => {
    const stored = { ...calibrated(8409, 3220), processed: true };
    const stage = createStage(undefined, [stored], 'native');
    stage.process(true);
    stage.hear(8409);
    stage.open();
    stage.hear(10_797);

    expect(stage.state().latencySource).toBe('calibrated');
    expect(stage.heard()).toBe(10_797 + 3220);
    expect(stage.saved()).toEqual({ [pairKey]: [stored] });
  });
});

describe.each<[string, OutputClockBasis | undefined, EngineKind]>([
  ['WebKit', 'quantum', 'browser'],
  ['Chromium', 'timestamp', 'browser'],
  ['the native engine', undefined, 'native'],
])('an output latency set by hand on %s', (_, basis, engine) => {
  const setByHand = (frameCount: number) => {
    const stage = createStage(basis, [], engine);
    stage.hear(quantum);
    stage.open(bluetoothFloor);
    stage.correction.saveOutputLatency(frameCount);
    stage.report(9600);
    return stage;
  };

  it('is what is heard, above the estimate and below it', () => {
    expect(setByHand(12_000).heard()).toBe(12_000);
    expect(setByHand(3000).heard()).toBe(3000);
  });

  it('moves the takes with the picture and is kept for the pair', () => {
    const stage = setByHand(3000);
    stage.time(4000);

    expect(stage.recording()).toBe(3000 + (4000 - quantum));
    expect(stage.state().latencySource).toBe('manual');
    expect(stage.saved()).toEqual({
      [pairKey]: [{ ...calibrated(quantum, 3000 - quantum), source: 'manual' }],
    });
  });

  it('moves only the picture after a calibration that could not split the delay', () => {
    const stage = createStage(basis, [], engine);
    stage.hear(quantum);
    stage.open(bluetoothFloor);
    stage.correction.saveMeasured(14_000);
    stage.correction.saveOutputLatency(12_000);
    stage.correction.saveOutputLatency(3000);

    expect(stage.heard()).toBe(3000);
    expect(stage.recording()).toBe(14_000);
  });

  it('moves the takes with the picture after a calibration that split the delay', () => {
    const stage = createStage(basis, [], engine);
    stage.hear(quantum);
    stage.open(bluetoothFloor);
    stage.time(4000);
    stage.correction.saveMeasured(14_000, 4000);
    const share = stage.recording() - stage.heard();
    stage.correction.saveOutputLatency(3000);

    expect(stage.recording()).toBe(3000 + share);
  });
});
