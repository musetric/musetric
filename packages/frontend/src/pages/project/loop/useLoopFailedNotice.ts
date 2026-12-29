import RepeatIcon from '@mui/icons-material/Repeat';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { useProjectStore } from '../store.js';
import { keepChosenTry } from './loopActions.js';

export const useLoopFailedNotice = (projectId: number): Notice | undefined => {
  const { t } = useTranslation();
  const failed = useProjectStore(
    (state) => state.loopLeaving?.phase === 'failed',
  );
  if (!failed) {
    return undefined;
  }
  return {
    id: 'loopKeep',
    kind: 'trouble',
    Icon: RepeatIcon,
    title: t('pages.project.loop.keepFailed.title'),
    text: t('pages.project.loop.keepFailed.text'),
    main: {
      name: t('app.notices.tryAgain'),
      short: t('app.notices.again'),
      keepsNotice: true,
      press: () => {
        void keepChosenTry(projectId);
      },
    },
    onClose: () => {
      useProjectStore.getState().setLoopLeaving(undefined);
    },
  };
};
