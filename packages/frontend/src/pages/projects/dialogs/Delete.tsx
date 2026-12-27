import {
  Alert,
  Box,
  Button,
  CircularProgress,
  DialogActions,
  DialogContent,
  Stack,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { BusyButton } from '../../../components/BusyButton.js';
import { DialogWindow } from '../../../components/window/DialogWindow.js';
import { ProjectPreview } from '../cards/Preview.js';

export type DeleteDialogProps = {
  projectId: number;
};
export const DeleteDialog: FC<DeleteDialogProps> = (props) => {
  const { projectId } = props;

  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const projectInfo = useQuery(endpoints.project.get(projectId));

  const close = () => {
    routes.home.navigate();
  };

  const deleteProject = useMutation(
    endpoints.project.remove(queryClient, projectId),
  );

  return (
    <DialogWindow
      open
      title={t('pages.projects.dialogs.delete.title')}
      onKeyDown={(event) => {
        if (
          event.key === 'Enter' &&
          !(event.target instanceof HTMLButtonElement) &&
          !deleteProject.isPending
        ) {
          event.preventDefault();
          deleteProject.mutate(undefined, { onSuccess: close });
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        deleteProject.mutate(undefined, { onSuccess: close });
      }}
      onClose={close}
    >
      <DialogContent>
        <Stack direction='row' sx={{ gap: 3, alignItems: 'center', pt: 1 }}>
          <Box sx={{ width: 72, flexShrink: 0 }}>
            <ProjectPreview
              url={projectInfo.data?.previewUrl}
              name={projectInfo.data?.name}
            >
              {projectInfo.isPending && (
                <CircularProgress size={20} sx={{ color: 'text.primary' }} />
              )}
            </ProjectPreview>
          </Box>
          <Typography
            sx={{
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 3,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {projectInfo.data?.name}
          </Typography>
        </Stack>
        {deleteProject.isError && (
          <Alert severity='error' sx={{ mt: 2 }}>
            {t('pages.projects.dialogs.delete.failed')}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button
          color='primary'
          onClick={close}
          disabled={deleteProject.isPending}
        >
          {t('pages.projects.dialogs.delete.cancel')}
        </Button>
        <BusyButton
          type='submit'
          variant='contained'
          color='error'
          disabled={!projectInfo.isSuccess}
          busy={deleteProject.isPending}
        >
          {t('pages.projects.dialogs.delete.delete')}
        </BusyButton>
      </DialogActions>
    </DialogWindow>
  );
};
