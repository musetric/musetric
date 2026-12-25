import CloseIcon from '@mui/icons-material/Close';
import { Alert, Box, Button, IconButton, Snackbar } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../pages/project/store.js';
import { receivedSong, useReceivedSong } from './receivedSong.js';
import { routes } from './router/routes.js';

export const ReceivedSongFailedAlert: FC = () => {
  const { t } = useTranslation();
  const song = useReceivedSong();
  if (song?.status !== 'failed') {
    return undefined;
  }

  return (
    <Alert
      severity='error'
      closeText={t('app.receivedSong.close')}
      onClose={() => {
        receivedSong.finish(song.id);
      }}
    >
      {t('app.receivedSong.failed')}
    </Alert>
  );
};

export const ReceivedSongAlert: FC = () => {
  const { t } = useTranslation();
  const song = useReceivedSong();
  if (song?.status !== 'ready') {
    return undefined;
  }

  return (
    <Alert
      severity='info'
      sx={{ overflowWrap: 'anywhere' }}
      action={
        <>
          <Button
            color='inherit'
            size='small'
            onClick={() => routes.projectsCreate.navigate()}
          >
            {t('app.receivedSong.add')}
          </Button>
          <IconButton
            size='small'
            color='inherit'
            aria-label={t('app.receivedSong.close')}
            onClick={() => receivedSong.finish(song.id)}
          >
            <CloseIcon fontSize='small' />
          </IconButton>
        </>
      }
    >
      {t('app.receivedSong.message', { name: song.name })}
    </Alert>
  );
};

export const ReceivedSongNotice: FC = () => {
  const song = useReceivedSong();
  const onList = routes.home.useMatch() !== undefined;
  const adding = routes.projectsCreate.useMatch() !== undefined;
  const inSong = useProjectStore(
    (state) => state.visitedProjectId !== undefined,
  );

  if (!song || song.status === 'copying' || onList || adding || inSong) {
    return undefined;
  }

  return (
    <Snackbar
      open
      onClose={(_, reason) => {
        if (reason === 'clickaway') return;
        receivedSong.finish(song.id);
      }}
    >
      <Box>
        <ReceivedSongFailedAlert />
        <ReceivedSongAlert />
      </Box>
    </Snackbar>
  );
};
