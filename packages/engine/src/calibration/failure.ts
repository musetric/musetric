import { type CalibrationErrorCode } from '../state.js';
import { type CalibrationMeasurementResult } from './measurement.js';
import { type CalibrationOutputWatch } from './outputWatch.js';

const nameLoss = async (
  output: CalibrationOutputWatch,
  microphoneLost: boolean,
): Promise<CalibrationErrorCode | undefined> => {
  if (await output.hasChanged()) {
    return 'outputChanged';
  }
  return microphoneLost ? 'microphoneLost' : undefined;
};

export const nameFailure = async (
  output: CalibrationOutputWatch,
  microphoneLost: boolean,
): Promise<CalibrationErrorCode> =>
  (await nameLoss(output, microphoneLost)) ??
  (output.lagGrew() ? 'outputLagGrew' : 'calibration');

const unmeasuredCodes = {
  unanswered: 'calibration',
  stopped: 'outputChanged',
  lagGrew: 'outputLagGrew',
  noisy: 'noisy',
  unsteady: 'unsteady',
  quiet: 'quiet',
  silent: 'silent',
} satisfies Record<
  Exclude<CalibrationMeasurementResult['kind'], 'measured'>,
  CalibrationErrorCode
>;

export const nameRefusal = async (
  result: CalibrationMeasurementResult,
  output: CalibrationOutputWatch,
  microphoneLost: boolean,
): Promise<CalibrationErrorCode | undefined> => {
  const loss = await nameLoss(output, microphoneLost);
  if (loss || result.kind === 'measured') {
    return loss;
  }
  return unmeasuredCodes[result.kind];
};
