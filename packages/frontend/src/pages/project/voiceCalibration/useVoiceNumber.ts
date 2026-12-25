import { type VoiceLevelState } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { signedDb } from '../audioSettings/signedDb.js';
import { type CalibrationNumberProps } from '../calibration/CalibrationNumber.js';

const mostDb = 24;
const stepDb = 0.5;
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

const roundToStep = (db: number) => Math.round(db / stepDb) * stepDb;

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

export const useVoiceNumberByHand = (
  heard: boolean,
): CalibrationNumberProps => {
  const { t } = useTranslation();
  const { text, meaning } = useVoiceNumber();
  const asideDb = useEngineStore((state) => state.voiceLevel.asideDb);
  return {
    text,
    source: meaning,
    note: heard
      ? t('pages.project.voiceCalibration.number.note.heard')
      : t('pages.project.voiceCalibration.number.note.mark'),
    label: t('pages.project.voiceCalibration.number.label'),
    lessLabel: t('pages.project.voiceCalibration.number.less'),
    moreLabel: t('pages.project.voiceCalibration.number.more'),
    value: Math.min(mostDb, Math.max(-mostDb, roundToStep(asideDb))),
    min: -mostDb,
    max: mostDb,
    step: stepDb,
    mark: 0,
    onChange: (value) => {
      engine.voiceLevel.setAside(roundToStep(value));
    },
  };
};

export const keepVoiceNumber = (): void => {
  const { set, asideDb } = engine.store.get().voiceLevel;
  if (!set) {
    engine.voiceLevel.setAside(asideDb);
  }
};
