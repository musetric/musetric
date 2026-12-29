import QueueMusicIcon from '@mui/icons-material/QueueMusic';
import { useTranslation } from 'react-i18next';
import {
  forgetProcessingFailure,
  useProcessingFailure,
} from '../../api/processingFailure.js';
import { type Notice } from '../../app/notices/notice.js';

export const useProcessingFailedNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const failure = useProcessingFailure((state) => state.failure);
  if (!failure) {
    return undefined;
  }

  const titles = {
    pause: t('pages.processing.pauseFailed'),
    resume: t('pages.processing.resumeFailed'),
    retry: t('pages.processing.retryFailed'),
    order: t('pages.processing.orderFailed'),
  };
  return {
    id: `processing-${failure.change}`,
    kind: 'trouble',
    Icon: QueueMusicIcon,
    title: titles[failure.change],
    text: failure.refused
      ? t('app.notices.refused')
      : t('app.notices.unanswered'),
    main: {
      name: t('app.notices.tryAgain'),
      short: t('app.notices.again'),
      press: failure.askAgain,
    },
    onClose: forgetProcessingFailure,
  };
};
