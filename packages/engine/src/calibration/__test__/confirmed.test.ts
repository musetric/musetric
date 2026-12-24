import { afterEach, describe, expect, it, vi } from 'vitest';
import { delayStandMs } from '../delayDoubt.js';
import { type StoredLatency } from '../storage.js';
import { calibrated, createStage } from './correction.fixtures.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a calibration taken once more', () => {
  const calibrateAgain = (
    stored: StoredLatency,
    roundTripFrameCount: number | undefined,
    changeFrameCount: number,
  ) => {
    const stage = createStage('timestamp', [stored]);
    stage.hear(1000);
    stage.open();
    if (roundTripFrameCount !== undefined) {
      stage.time(roundTripFrameCount);
    }
    stage.correction.saveMeasured(
      stage.recording() + changeFrameCount,
      roundTripFrameCount,
    );
    return stage;
  };

  it.each([undefined, 3000])(
    'is confirmed by the number it held, with a round trip of %s',
    (roundTripFrameCount) => {
      const stored = calibrated(1000, 5000);
      const near = calibrateAgain(stored, roundTripFrameCount, -1440);
      const far = calibrateAgain(stored, roundTripFrameCount, 1441);

      expect(near.state().latencyConfirmed).toBe(true);
      expect(far.state().latencyConfirmed).toBe(false);
    },
  );

  it('is not confirmed by a number near one set by hand', () => {
    const byHand: StoredLatency = {
      ...calibrated(1000, 5000),
      source: 'manual',
    };

    const stage = calibrateAgain(byHand, 3000, 0);

    expect(stage.state().latencyConfirmed).toBe(false);
  });

  it('is found confirmed when its devices come back', () => {
    vi.useFakeTimers();
    const stage = createStage('timestamp', [
      { ...calibrated(1000, 5000), confirmed: true },
    ]);
    stage.hear(1000);
    stage.open();
    expect(stage.state().latencyConfirmed).toBe(true);

    stage.hear(9000);
    vi.advanceTimersByTime(delayStandMs);
    expect(stage.state().latencyConfirmed).toBe(false);
  });
});
