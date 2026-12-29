import AudioFileIcon from '@mui/icons-material/AudioFile';
import { useTranslation } from 'react-i18next';
import { type Notice } from './notices/notice.js';
import { receivedSong, useReceivedSong } from './receivedSong.js';
import { routes } from './router/routes.js';

export const useReceivedSongNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const song = useReceivedSong();
  if (!song || song.status === 'copying') {
    return undefined;
  }
  const { id } = song;
  const onClose = () => {
    receivedSong.finish(id);
  };

  if (song.status === 'failed') {
    return {
      id: `receivedFailed-${id}`,
      kind: 'trouble',
      Icon: AudioFileIcon,
      title: t('app.receivedSong.failed.title'),
      text: t('app.receivedSong.failed.text'),
      onClose,
    };
  }
  return {
    id: `received-${id}`,
    kind: 'tip',
    waits: true,
    Icon: AudioFileIcon,
    title: t('app.receivedSong.title'),
    text: t('app.receivedSong.message', { name: song.name }),
    main: {
      name: t('app.receivedSong.add'),
      short: t('app.receivedSong.add'),
      keepsNotice: true,
      press: () => {
        routes.projectsCreate.navigate();
      },
    },
    onClose,
  };
};
