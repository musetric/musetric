import { type CalibrationErrorCode } from '@musetric/engine';
import { type TFunction } from 'i18next';
import {
  type CalibrationDevice,
  type CalibrationPlace,
} from './calibrationPlace.js';
import { type HandleWords } from './HandleSentence.js';
import { loudEnoughVolume } from './useOutputVolume.js';
import { type SungTakeState } from './useSungTake.js';
import { type TimingFlow } from './useTimingFlow.js';

export type TimingSetup = {
  device: CalibrationDevice;
  place: CalibrationPlace;
};

const describeAsking = (t: TFunction, setup: TimingSetup): string => {
  const { device, place } = setup;
  const speakers: Record<CalibrationDevice, string> = {
    phone: t('pages.project.calibration.ask.speaker.phone'),
    tablet: t('pages.project.calibration.ask.speaker.tablet'),
    computer: t('pages.project.calibration.ask.speaker.computer'),
  };
  const asks: Record<CalibrationPlace, string> = {
    headphones:
      device === 'computer'
        ? t('pages.project.calibration.ask.headphones.computer')
        : t('pages.project.calibration.ask.headphones.mobile'),
    speaker: speakers[device],
    unknown: t('pages.project.calibration.ask.unknown'),
  };
  return asks[place];
};

const describeListening = (
  t: TFunction,
  setup: TimingSetup,
  heard: boolean,
): HandleWords => {
  if (!heard) {
    return {
      text: t('pages.project.calibration.listening.ready'),
      tone: 'working',
    };
  }
  return {
    text:
      setup.place === 'headphones'
        ? t('pages.project.calibration.listening.clear.headphones')
        : t('pages.project.calibration.listening.clear.output'),
    tone: 'working',
  };
};

const describeQuiet = (
  t: TFunction,
  outputVolume: number | undefined,
): HandleWords => {
  if (outputVolume === undefined) {
    return { text: t('pages.project.calibration.quiet.turnUp'), tone: 'wrong' };
  }
  return outputVolume >= loudEnoughVolume
    ? { text: t('pages.project.calibration.quiet.loudEnough'), tone: 'calm' }
    : { text: t('pages.project.calibration.volume.low'), tone: 'wrong' };
};

const describeUnsure = (t: TFunction): HandleWords => ({
  text: t('pages.project.calibration.unsure'),
  tone: 'wrong',
});

const describeSilence = (t: TFunction, setup: TimingSetup): HandleWords => ({
  text:
    setup.place === 'headphones'
      ? t('pages.project.calibration.silent.headphones')
      : t('pages.project.calibration.silent.output'),
  tone: 'wrong',
});

export type ReplacedDevice = 'output' | 'microphone';

export type TimingWordsOptions = {
  flow: TimingFlow;
  setup: TimingSetup;
  heard: boolean;
  outputVolume?: number;
  replaced?: ReplacedDevice;
};

const describeError = (
  t: TFunction,
  error: CalibrationErrorCode,
  words: TimingWordsOptions,
): HandleWords => {
  const { setup, outputVolume, flow } = words;
  const unsure = flow.scene === 'laid';
  const failed: HandleWords = {
    text: t('pages.project.calibration.failed'),
    tone: 'wrong',
  };
  const messages: Record<CalibrationErrorCode, HandleWords> = {
    noisy: unsure ? describeUnsure(t) : describeSilence(t, setup),
    unsteady: unsure ? describeUnsure(t) : describeSilence(t, setup),
    quiet: describeQuiet(t, outputVolume),
    silent: describeSilence(t, setup),
    outputChanged: {
      text: t('pages.project.calibration.lost.output'),
      tone: 'wrong',
    },
    outputLagGrew: {
      text: t('pages.project.calibration.lost.lag'),
      tone: 'wrong',
    },
    microphoneLost: {
      text: t('pages.project.calibration.lost.microphone'),
      tone: 'wrong',
    },
    preview: failed,
    output: failed,
    calibration: failed,
  };
  return messages[error];
};

const describeSungTake = (
  t: TFunction,
  state: SungTakeState,
  headphones: boolean,
): HandleWords => {
  if (state === 'stuck') {
    return { text: t('pages.project.calibration.take.stuck'), tone: 'wrong' };
  }
  if (state === 'same') {
    return {
      text: headphones
        ? t('pages.project.calibration.take.same.headphones')
        : t('pages.project.calibration.take.same.output'),
      tone: 'good',
    };
  }
  return {
    text: headphones
      ? t('pages.project.calibration.take.found.headphones')
      : t('pages.project.calibration.take.found.output'),
    tone: 'good',
  };
};

export const describeTiming = (
  t: TFunction,
  options: TimingWordsOptions,
): HandleWords => {
  const { flow, setup, heard, replaced } = options;
  const { scene, delay, error, hand, arriving, sungTake } = flow;
  if (scene === 'run') {
    return describeListening(t, setup, heard);
  }
  if (error) {
    return describeError(t, error, options);
  }
  if (scene === 'ask') {
    return replaced
      ? {
          text:
            replaced === 'output'
              ? t('pages.project.calibration.lost.output')
              : t('pages.project.calibration.lost.input'),
          tone: 'wrong',
        }
      : { text: describeAsking(t, setup), tone: 'calm' };
  }
  if (arriving) {
    return describeListening(t, setup, true);
  }
  if (delay.heard?.met) {
    return sungTake
      ? describeSungTake(t, sungTake, setup.place === 'headphones')
      : { text: t('pages.project.calibration.met'), tone: 'good' };
  }
  return delay.heard?.sure === false && !hand
    ? describeUnsure(t)
    : { text: t('pages.project.calibration.pull'), tone: 'calm' };
};
