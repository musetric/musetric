import {
  leastGainDb,
  mostGainDb,
  type VoiceLevelState,
} from '@musetric/engine';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationSliderProps } from '../calibration/CalibrationSlider.js';

const wholeDb = (db: number) => Math.round(db) || 0;

export type StandingTexts = Record<'same' | 'under' | 'over', string>;

export const pickStanding = (value: number, texts: StandingTexts): string => {
  if (value === 0) {
    return texts.same;
  }
  return value < 0 ? texts.under : texts.over;
};

const describeStanding = (
  t: TFunction,
  voiceLevel: VoiceLevelState,
): string => {
  const { gainDb, singerGainDb } = voiceLevel;
  if (singerGainDb === undefined) {
    return t('pages.project.voiceCalibration.number.guess');
  }
  const besideDb = wholeDb(gainDb) - wholeDb(singerGainDb);
  const size = { value: Math.abs(besideDb) };
  return pickStanding(besideDb, {
    same: t('pages.project.voiceCalibration.standing.same'),
    under: t('pages.project.voiceCalibration.standing.under', size),
    over: t('pages.project.voiceCalibration.standing.over', size),
  });
};

export type VoiceNumber = {
  text: string;
  standing: string;
};

export const useVoiceNumber = (): VoiceNumber => {
  const { t } = useTranslation();
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const value = wholeDb(voiceLevel.gainDb);
  return {
    text: t('pages.project.voiceCalibration.number.value', {
      value: value > 0 ? `+${value}` : value,
    }),
    standing: describeStanding(t, voiceLevel),
  };
};

export const useVoiceSlider = (): CalibrationSliderProps => {
  const { t } = useTranslation();
  const { gainDb, singerGainDb } = useEngineStore((state) => state.voiceLevel);
  const { text } = useVoiceNumber();
  const mark = singerGainDb === undefined ? undefined : wholeDb(singerGainDb);
  return {
    text,
    label: t('pages.project.audioSettings.voiceLevel.title'),
    lessLabel: t('pages.project.voiceCalibration.number.less'),
    moreLabel: t('pages.project.voiceCalibration.number.more'),
    value: wholeDb(gainDb),
    min: leastGainDb,
    max: mostGainDb,
    step: 1,
    mark,
    fromMark: true,
    markLabel: t('pages.project.voiceCalibration.number.singer'),
    onChange: (next) => {
      engine.voiceLevel.setGain(
        singerGainDb !== undefined && next === mark ? singerGainDb : next,
      );
    },
  };
};

export const keepVoiceNumber = (): void => {
  const { set, gainDb } = engine.store.get().voiceLevel;
  if (!set) {
    engine.voiceLevel.setGain(gainDb);
  }
};
