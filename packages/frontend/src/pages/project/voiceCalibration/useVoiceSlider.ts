import { leastGainDb, mostGainDb } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { type CalibrationSliderProps } from '../calibration/CalibrationSlider.js';
import { getMark, type VoiceHandle, wholeDb } from './voiceHandle.js';
import { describeGain } from './voiceWords.js';

export type VoiceSliderOptions = {
  handle: VoiceHandle;
  markLabel: string;
  onTurn: (gainDb: number) => void;
};

export const useVoiceSlider = (
  options: VoiceSliderOptions,
): CalibrationSliderProps => {
  const { handle, markLabel, onTurn } = options;
  const { t } = useTranslation();
  return {
    text: describeGain(t, handle.gainDb),
    label: t('pages.project.audioSettings.voiceLevel.title'),
    lessLabel: t('pages.project.voiceCalibration.number.less'),
    moreLabel: t('pages.project.voiceCalibration.number.more'),
    value: wholeDb(handle.gainDb),
    min: leastGainDb,
    max: mostGainDb,
    step: 1,
    mark: getMark(handle.markDb),
    markLabel,
    onChange: onTurn,
  };
};
