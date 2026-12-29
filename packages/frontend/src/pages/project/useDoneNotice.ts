import CheckIcon from '@mui/icons-material/Check';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../app/notices/notice.js';
import { type DoneWork, useProjectStore } from './store.js';

export const useDoneNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const done = useProjectStore((state) => state.doneWork);
  const covered = useProjectStore(
    (state) =>
      state.audioSettingsOpen || state.voiceCalibrationPrompt !== undefined,
  );

  if (!done || covered) {
    return undefined;
  }
  const titles: Record<DoneWork, string> = {
    takeInTime: t('pages.project.done.takeInTime'),
    takeAsLoud: t('pages.project.done.takeAsLoud'),
    bothAsLoud: t('pages.project.done.bothAsLoud'),
    calibrationsForgotten: t('pages.project.done.calibrationsForgotten'),
  };
  return {
    id: done,
    kind: 'done',
    Icon: CheckIcon,
    title: titles[done],
    onClose: () => {
      useProjectStore.getState().setDoneWork(undefined);
    },
  };
};
