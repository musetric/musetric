import {
  Alert,
  Button,
  DialogActions,
  DialogContent,
  Stack,
  Typography,
} from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { BusyButton } from '../../../components/BusyButton.js';
import { DialogWindow } from '../../../components/window/DialogWindow.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { useRemoveRecording } from './recordingChange.js';

export const RecordingDeleteDialog: FC = () => {
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const deletingRecordingId = useProjectStore(
    (state) => state.deletingRecordingId,
  );
  const setDeletingRecordingId = useProjectStore(
    (state) => state.setDeletingRecordingId,
  );
  const target = useEngineStore((state) =>
    state.recordings.find((recording) => recording.id === deletingRecordingId),
  );
  const removed = useRemoveRecording(projectId);

  const close = () => {
    setDeletingRecordingId(undefined);
    removed.reset();
  };

  if (!target) {
    return undefined;
  }

  return (
    <DialogWindow
      open
      title={t('pages.project.recording.deleteDialog.title', {
        name: target.name,
      })}
      onClose={close}
    >
      <DialogContent>
        <Stack sx={{ gap: 2 }}>
          <Typography variant='body2' sx={{ color: 'text.secondary' }}>
            {t('pages.project.recording.deleteDialog.text')}
          </Typography>
          {removed.isError && (
            <Alert severity='error'>
              {t('pages.project.recording.deleteFailed')}
            </Alert>
          )}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>
          {t('pages.project.recording.deleteDialog.cancel')}
        </Button>
        <BusyButton
          color='error'
          variant='contained'
          busy={removed.isPending}
          onClick={() => {
            removed.mutate(target.id, { onSuccess: close });
          }}
        >
          {t('pages.project.recording.deleteDialog.confirm')}
        </BusyButton>
      </DialogActions>
    </DialogWindow>
  );
};
