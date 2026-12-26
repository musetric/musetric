import { afterEach, expect, it, vi } from 'vitest';
import { getCalibrationNeeded } from '../../state.js';
import { readSungTake } from '../sungTake.js';
import { calibrated, createStage, pairKey } from './correction.fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it.each([undefined, 'quantum', 'timestamp'] as const)(
  'leaves the devices as before their first calibration, by the basis %s',
  (basis) => {
    const stage = createStage(basis, [
      { ...calibrated(1000, 5000), confirmed: true },
      calibrated(4000, 700),
    ]);
    stage.hear(1000);
    stage.open();
    stage.store.update((state) => {
      state.sungTake = readSungTake(state, 'take');
      state.takeShift = { takeId: 'take', lateSeconds: 0.1 };
      state.calibrationSkippedPairKeys = ['other', pairKey];
    });
    expect(getCalibrationNeeded(stage.state())).toBe(false);

    stage.correction.forget();

    expect(stage.state()).toMatchObject({
      latencySource: 'estimated',
      latencyConfirmed: false,
      latencyUnheard: false,
      latencyDevicePairKey: pairKey,
      outputCorrectionFrameCount: undefined,
      sungTake: undefined,
      takeShift: undefined,
      calibrationSkippedPairKeys: ['other'],
    });
    expect(getCalibrationNeeded(stage.state())).toBe(true);
    expect(stage.saved()).toEqual({});

    stage.hear(4000);
    expect(stage.state().latencySource).toBe('estimated');
  },
);

it('keeps a calibration made after it', () => {
  const stage = createStage('timestamp', [calibrated(1000, 5000)]);
  stage.hear(1000);
  stage.open();

  stage.correction.forget();
  stage.correction.saveOutputLatency(3000);

  expect(stage.state().latencySource).toBe('manual');
  expect(stage.saved()).toMatchObject({ [pairKey]: [{ source: 'manual' }] });
});
