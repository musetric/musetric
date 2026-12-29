import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { useProjectStore } from '../store.js';
import {
  forgetMixdownFailure,
  startMixdownExport,
  useMixdownExports,
} from './mixdownExport.js';

export const useExportFailedNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const failed = useMixdownExports((state) => state.failed);
  const visitedId = useProjectStore((state) => state.visitedProjectId);
  const open = useProjectStore((state) => state.mixdownOpen);
  const failure = [...failed].find((told) => !open || told[0] !== visitedId);
  if (!failure) {
    return undefined;
  }

  const [projectId, creation] = failure;
  return {
    id: `export-${projectId}`,
    kind: 'trouble',
    Icon: DownloadRoundedIcon,
    title: t('pages.project.mixdown.notExported.title'),
    text: t('pages.project.mixdown.notExported.text'),
    main: {
      name: t('app.notices.tryAgain'),
      short: t('app.notices.again'),
      press: () => {
        startMixdownExport(projectId, creation);
        if (projectId === visitedId) {
          useProjectStore.getState().setMixdownOpen(true);
        }
      },
    },
    onClose: () => {
      forgetMixdownFailure(projectId);
    },
  };
};
