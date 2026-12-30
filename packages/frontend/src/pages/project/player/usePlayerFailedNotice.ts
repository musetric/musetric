import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import {
  type EngineState,
  hasJustStopped,
  isPlaying,
  isRecording,
} from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

type PlayerState = Pick<
  EngineState,
  'outputClosed' | 'routeStop' | 'transport'
> & {
  statuses: Pick<EngineState['statuses'], 'player'>;
};

export const isPlayerFailed = (state: PlayerState): boolean =>
  (state.statuses.player === 'error' || state.outputClosed) &&
  !hasJustStopped(state) &&
  !isPlaying(state) &&
  !isRecording(state);

export const usePlayerFailedNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const failed = useEngineStore(isPlayerFailed);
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
