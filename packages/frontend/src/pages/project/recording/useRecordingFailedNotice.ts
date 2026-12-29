import EditOffIcon from '@mui/icons-material/EditOff';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

export const useRecordingFailedNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const failure = useProjectStore((state) => state.recordingFailure);
  const made = useEngineStore((state) => failure?.isMade(state.recordings));
  if (!failure || made) {
    return undefined;
  }

  const titles = {
    create: t('pages.project.recording.failed.create'),
    activate: t('pages.project.recording.failed.activate'),
    rename: t('pages.project.recording.failed.rename'),
    remove: t('pages.project.recording.failed.remove'),
  };
  return {
    id: `recording-${failure.change}`,
    kind: 'trouble',
    Icon: EditOffIcon,
    title: titles[failure.change],
    text: failure.refused
      ? t('app.notices.refused')
      : t('app.notices.unanswered'),
    main: {
      name: t('app.notices.tryAgain'),
      short: t('app.notices.again'),
      press: failure.askAgain,
    },
    onClose: () => {
      useProjectStore.getState().setRecordingFailure(undefined);
    },
  };
};
