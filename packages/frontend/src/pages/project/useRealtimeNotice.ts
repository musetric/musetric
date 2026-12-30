import AudioFileIcon from '@mui/icons-material/AudioFile';
import HourglassEmptyIcon from '@mui/icons-material/HourglassEmpty';
import WifiIcon from '@mui/icons-material/Wifi';
import WifiOffIcon from '@mui/icons-material/WifiOff';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../app/notices/notice.js';
import { routes } from '../../app/router/routes.js';
import { noticeTints } from '../../app/theme/noticeLook.js';
import { useEngineStore } from '../../engine/useEngineStore.js';

export const useRealtimeNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const notice = useEngineStore((state) => state.realtimeNotice);
  const holdsTake = useEngineStore((state) => state.takeUndelivered);

  if (notice === 'waiting') {
    return {
      id: notice,
      kind: 'now',
      Icon: HourglassEmptyIcon,
      busy: true,
      title: t('pages.project.realtime.waiting.title'),
      text: t('pages.project.realtime.waiting.text'),
    };
  }
  if (notice === 'unsteady') {
    return {
      id: notice,
      kind: 'now',
      Icon: WifiOffIcon,
      busy: true,
      title: t('pages.project.realtime.unsteady.title'),
      text: t('pages.project.realtime.unsteady.text'),
    };
  }
  if (notice === 'lost') {
    return {
      id: notice,
      kind: 'now',
      tint: noticeTints.red,
      Icon: WifiOffIcon,
      title: t('pages.project.realtime.lost.title'),
      text: holdsTake
        ? t('pages.project.realtime.lost.take')
        : t('pages.project.realtime.lost.text'),
    };
  }
  if (notice === 'restored') {
    return {
      id: notice,
      kind: 'done',
      Icon: WifiIcon,
      title: t('pages.project.realtime.restored'),
    };
  }
  if (notice === 'gone') {
    return {
      id: notice,
      kind: 'trouble',
      closable: false,
      Icon: AudioFileIcon,
      title: t('pages.project.realtime.gone.title'),
      text: t('pages.project.realtime.gone.text'),
      main: {
        name: t('pages.project.realtime.gone.songs'),
        short: t('pages.project.realtime.gone.songsShort'),
        keepsNotice: true,
        press: () => {
          routes.home.navigate();
        },
      },
    };
  }
  return undefined;
};
