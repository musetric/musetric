import AudioFileIcon from '@mui/icons-material/AudioFile';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../app/notices/notice.js';
import { setDropFailure, useDropFailure } from './dropFailure.js';

export const useDropFailedNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const failure = useDropFailure((state) => state.failure);
  if (!failure) {
    return undefined;
  }

  const { tryAgain } = failure;
  return {
    id: 'dropFailed',
    kind: 'trouble',
    Icon: AudioFileIcon,
    title: t('pages.projects.drop.failed.title'),
    text: tryAgain
      ? t('pages.projects.drop.failed.text')
      : t('pages.projects.drop.failed.unsupported'),
    main: tryAgain && {
      name: t('app.notices.tryAgain'),
      short: t('app.notices.again'),
      press: tryAgain,
    },
    onClose: () => {
      setDropFailure(undefined);
    },
  };
};
