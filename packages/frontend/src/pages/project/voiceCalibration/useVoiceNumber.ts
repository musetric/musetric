import { type VoiceLevelState } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { signedDb } from '../audioSettings/signedDb.js';
import { type CalibrationSliderProps } from '../calibration/CalibrationSlider.js';

const mostDb = 24;
const audibleDb = 0.75;
const littleDb = 3;
const muchDb = 8;

const describeAside = (t: TFunction, voiceLevel: VoiceLevelState): string => {
  const { asideDb, sung } = voiceLevel;
  const size = Math.abs(asideDb);
  if (!sung) {
    return t('pages.project.voiceCalibration.number.guess');
  }
  if (size < audibleDb) {
    return t('pages.project.voiceCalibration.number.same');
  }
  const louder = asideDb > 0;
  if (size < littleDb) {
    return louder
      ? t('pages.project.voiceCalibration.number.littleLouder')
      : t('pages.project.voiceCalibration.number.littleQuieter');
  }
  if (size < muchDb) {
    return louder
      ? t('pages.project.voiceCalibration.number.louder')
      : t('pages.project.voiceCalibration.number.quieter');
  }
  return louder
    ? t('pages.project.voiceCalibration.number.muchLouder')
    : t('pages.project.voiceCalibration.number.muchQuieter');
};

export type VoiceNumber = {
  text: string;
  meaning: string;
};

export const useVoiceNumber = (): VoiceNumber => {
  const { t } = useTranslation();
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const tenths = Math.round(voiceLevel.asideDb * 10) / 10;
  const value = tenths === 0 ? '0' : signedDb(tenths);
  return {
    text: t('pages.project.voiceCalibration.number.value', { value }),
    meaning: describeAside(t, voiceLevel),
  };
};

export type StandingTexts = Record<'same' | 'under' | 'over', string>;

export const pickStanding = (value: number, texts: StandingTexts): string => {
  if (value === 0) {
    return texts.same;
  }
  return value < 0 ? texts.under : texts.over;
};

export type VoiceByHand = {
  standing: string;
  number: string;
  slider: CalibrationSliderProps;
};

export const useVoiceByHand = (): VoiceByHand => {
  const { t } = useTranslation();
  const asideDb = useEngineStore((state) => state.voiceLevel.asideDb);
  const value = Math.round(asideDb) || 0;
  const size = { value: Math.abs(value) };
  const standing = pickStanding(value, {
    same: t('pages.project.voiceCalibration.standing.same'),
    under: t('pages.project.voiceCalibration.standing.under', size),
    over: t('pages.project.voiceCalibration.standing.over', size),
  });
  return {
    standing,
    number: t('pages.project.voiceCalibration.number.value', {
      value: value > 0 ? `+${value}` : value,
    }),
    slider: {
      text: standing,
      label: t('pages.project.voiceCalibration.number.label'),
      lessLabel: t('pages.project.voiceCalibration.number.less'),
      moreLabel: t('pages.project.voiceCalibration.number.more'),
      value: Math.min(mostDb, Math.max(-mostDb, value)),
      min: -mostDb,
      max: mostDb,
      step: 1,
      mark: 0,
      fromMark: true,
      markLabel: t('pages.project.voiceCalibration.number.singer'),
      onChange: engine.voiceLevel.setAside,
    },
  };
};

export const keepVoiceNumber = (): void => {
  const { set, asideDb } = engine.store.get().voiceLevel;
  if (!set) {
    engine.voiceLevel.setAside(asideDb);
  }
};
