import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import { type CalibrationErrorCode } from '../state.js';
import { type CalibrationMeasurementResult } from './measurement.js';

const unmeasuredCodes = {
  measured: undefined,
  stopped: undefined,
  unanswered: 'calibration',
  lagGrew: 'outputLagGrew',
  noisy: 'noisy',
  unsteady: 'unsteady',
  quiet: 'quiet',
  silent: 'silent',
} satisfies Record<
  CalibrationMeasurementResult['kind'],
  CalibrationErrorCode | undefined
>;

export type MicrophoneWatch = {
  lost: Promise<void>;
  nameRefusal: (
    result: CalibrationMeasurementResult,
  ) => CalibrationErrorCode | undefined;
  nameFailure: () => CalibrationErrorCode;
};

export const watchMicrophone = (
  microphone: EngineMicrophone,
): MicrophoneWatch => {
  const roundTrip = microphone.exactRoundTripLatency;
  const lost = Promise.withResolvers<void>();
  let isLost = false;
  void microphone.whenLost?.().then(() => {
    isLost = true;
    lost.resolve();
  });
  return {
    lost: lost.promise,
    nameRefusal: (result) =>
      isLost ? 'microphoneLost' : unmeasuredCodes[result.kind],
    nameFailure: () => {
      if (isLost) {
        return 'microphoneLost';
      }
      const lagGrew =
        roundTrip !== undefined &&
        (microphone.exactRoundTripLatency ?? roundTrip) > roundTrip;
      return lagGrew ? 'outputLagGrew' : 'calibration';
    },
  };
};

export const readUnsureGuess = (
  result: CalibrationMeasurementResult,
  refusal: CalibrationErrorCode | undefined,
): number | undefined =>
  refusal === result.kind && 'guessFrameCount' in result
    ? result.guessFrameCount
    : undefined;
