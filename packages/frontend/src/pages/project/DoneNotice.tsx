import { Alert } from '@mui/material';
import { type FC, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { type DoneWork, useProjectStore } from './store.js';

const shownMs = 6000;

export const DoneNotice: FC = () => {
  const { t } = useTranslation();
  const done = useProjectStore((state) => state.doneWork);
  const setDoneWork = useProjectStore((state) => state.setDoneWork);
  const covered = useProjectStore(
    (state) =>
      state.audioSettingsOpen || state.voiceCalibrationPrompt !== undefined,
  );

  useEffect(() => {
    if (!done || covered) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setDoneWork(undefined);
    }, shownMs);
    return () => {
      clearTimeout(timer);
    };
  }, [done, covered, setDoneWork]);

  if (!done) {
    return undefined;
  }
  const texts: Record<DoneWork, string> = {
    takeInTime: t('pages.project.done.takeInTime'),
    takeAsLoud: t('pages.project.done.takeAsLoud'),
    bothAsLoud: t('pages.project.done.bothAsLoud'),
    calibrationsForgotten: t('pages.project.done.calibrationsForgotten'),
  };
  return <Alert severity='success'>{texts[done]}</Alert>;
};
