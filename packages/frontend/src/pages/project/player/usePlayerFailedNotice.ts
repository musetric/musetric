import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { isPlaying, isRecording } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const usePlayerFailedNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const failed = useEngineStore(
    (state) =>
      (state.statuses.player === 'error' || state.outputClosed) &&
      !state.routeStop &&
      !isPlaying(state) &&
      !isRecording(state),
  );
  if (!failed) {
    return undefined;
  }
  return {
    id: 'soundStopped',
    kind: 'trouble',
    Icon: VolumeUpIcon,
    title: t('pages.project.player.failed.title'),
    text: t('pages.project.player.failed.text'),
    main: {
      name: t('pages.project.player.failed.play'),
      short: t('pages.project.player.failed.play'),
      keepsNotice: true,
      press: () => {
        void engine.player.play();
      },
    },
  };
};
