import { describe, expect, it } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { createClickListeners } from '../clickListeners.js';
import { type RecordingLatencyCalibrationClickPeak } from '../protocol.cross.js';

const hear = (
  clickIndex: number,
  verdict: RecordingLatencyCalibrationClickPeak['verdict'] = 'clear',
): RecordingLatencyCalibrationClickPeak => ({
  clickIndex,
  peak: {
    clickFrame: 0,
    onsetFrame: 0,
    peakValue: 1,
    noiseValue: 0,
    tone: verdict === 'missed' ? 0.03 : 0.8,
  },
  verdict,
});

const createStage = (timedRoundTripFrameCount?: number) => {
  const store = createStore<EngineStoreState>({
    ...initialEngineState,
    outputLatencyFrameCount: 2000,
    timedRoundTripFrameCount,
    calibrationClicks: Array.from({ length: 5 }, () => 'pending'),
  });
  return { store, listeners: createClickListeners(store) };
};

describe('what the page is told of the clicks', () => {
  it('is the click that plays, each once', () => {
    const { store, listeners } = createStage();
    const told: number[] = [];
    store.subscribe(
      (state) => state.calibrationClickIndex,
      (index) => {
        told.push(index);
      },
    );
    for (const clickIndex of [-1, 0, 0, 1, 1, 2]) {
      listeners.onLevel({ clickIndex, level: 0 });
    }
    expect(told).toEqual([0, 1, 2]);
  });

  it('is how late the output played it, without the way of the microphone', () => {
    const { store, listeners } = createStage(2500);
    listeners.onPeak(hear(0), 10_500);
    listeners.onPeak(hear(1, 'faint'), 10_620);
    const { calibrationHeard, calibrationClicks } = store.get();
    expect(calibrationHeard.slice(0, 3)).toEqual([10_000, 10_120, undefined]);
    expect(calibrationClicks.slice(0, 3)).toEqual([
      'clear',
      'faint',
      'pending',
    ]);
  });

  it('lies around the kept delay where the round trip is not known', () => {
    const { store, listeners } = createStage();
    listeners.onPeak(hear(0), 7000);
    expect(store.get().calibrationHeard[0]).toBe(2000);
    listeners.onPeak(hear(1), 7100);
    listeners.onPeak(hear(2), 6900);
    expect(store.get().calibrationHeard.slice(0, 3)).toEqual([
      2000, 2100, 1900,
    ]);
  });

  it('is the last word on a click', () => {
    const { store, listeners } = createStage(2500);
    listeners.onPeak(hear(0), 900);
    listeners.onPeak(hear(0), 10_500);
    listeners.onPeak(hear(1, 'missed'), 700);
    const { calibrationHeard, calibrationClicks, calibrationTones } =
      store.get();
    expect(calibrationHeard.slice(0, 2)).toEqual([10_000, undefined]);
    expect(calibrationClicks[1]).toBe('missed');
    expect(calibrationTones).toEqual([0.8, 0.03]);
  });
});
