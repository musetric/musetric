import { type EngineState } from '@musetric/engine';
import { describe, expect, it } from 'vitest';
import {
  type Calibration,
  getCalibrationEnd,
  isOtherMissing,
} from '../calibrationOrder.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

describe('the end of a calibration', () => {
  const missingBoth = {
    latencySource: 'estimated',
    latencyDevicePairKey: 'b',
    calibrationSkippedPairKeys: [],
    latencyUnheard: false,
    voiceLevel: { missing: true },
  };
  const unheard = { latencyUnheard: true };
  const heard = { latencySource: 'calibrated' };
  const voiceSet = { voiceLevel: { missing: false } };

  it.each<[Calibration, object, boolean]>([
    ['timing', {}, true],
    ['timing', heard, true],
    ['timing', voiceSet, false],
    ['voice', {}, true],
    ['voice', voiceSet, true],
    ['voice', heard, false],
    ['voice', { ...voiceSet, ...unheard }, false],
  ])('of the %s knows whether the other one is missing: %o', (...row) => {
    const [calibration, state, missing] = row;
    expect(
      isOtherMissing(
        fake<EngineState>({ ...missingBoth, ...state }),
        calibration,
      ),
    ).toBe(missing);
  });

  it('leads on first, and starts only a take that was asked for', () => {
    expect(getCalibrationEnd('settings', true)).toBe('next');
    expect(getCalibrationEnd('record', true)).toBe('next');
    expect(getCalibrationEnd('recordTry', false)).toBe('start');
    expect(getCalibrationEnd('settings', false)).toBe('done');
    expect(getCalibrationEnd('take', false)).toBe('done');
  });
});
