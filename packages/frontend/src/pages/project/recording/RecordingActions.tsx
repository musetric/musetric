import AddRoundedIcon from '@mui/icons-material/AddRounded';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import { Box, Button, Stack } from '@mui/material';
import { getActiveRecording } from '@musetric/engine';
import { useIsMutating } from '@tanstack/react-query';
import { type FC, type RefObject, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { BusyButton } from '../../../components/BusyButton.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { chooseRecording } from '../loop/loopActions.js';
import { useProjectStore } from '../store.js';
import { useCreateRecording } from './recordingChange.js';
import { recordingTextSize } from './recordingLayout.js';
import { getRecordingNameFormId } from './recordingNameForm.js';

const actionSx = {
  height: 32,
  px: 2,
  fontSize: recordingTextSize,
  whiteSpace: 'nowrap',
  '@media (any-pointer: coarse)': {
    '&::after': { content: '""', position: 'absolute', inset: '-6px 0' },
  },
} as const;

export type RecordingActionsProps = {
  onlyCreate?: boolean;
  keyboardKeeperRef: RefObject<HTMLInputElement | null>;
};

export const RecordingActions: FC<RecordingActionsProps> = (props) => {
  const { onlyCreate = false, keyboardKeeperRef } = props;
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const active = useEngineStore(getActiveRecording);
  const single = useEngineStore((state) => state.recordings.length === 1);
  const setRenamingRecordingId = useProjectStore(
    (state) => state.setRenamingRecordingId,
  );
  const setDeletingRecordingId = useProjectStore(
    (state) => state.setDeletingRecordingId,
  );
  const creatingRecordingId = useProjectStore(
    (state) => state.creatingRecordingId,
  );
  const setCreatingRecordingId = useProjectStore(
    (state) => state.setCreatingRecordingId,
  );
  const created = useCreateRecording(projectId);
  const creating =
    useIsMutating({
      mutationKey: endpoints.recording.create(projectId).mutationKey,
    }) > 0;
  const naming =
    useIsMutating({
      mutationKey: endpoints.recording.edit(projectId).mutationKey,
    }) > 0;
  const newButtonRef = useRef<HTMLButtonElement>(null);

  const createRecording = () => {
    keyboardKeeperRef.current?.focus();
    created.mutate(undefined, {
      onSuccess: (response) => {
        setCreatingRecordingId(
          response.recordings.find((recording) => recording.active)?.id,
        );
      },
      onError: () => {
        newButtonRef.current?.focus();
      },
    });
  };

  const createButton = creatingRecordingId !== undefined && (
    <BusyButton
      type='submit'
      form={getRecordingNameFormId(creatingRecordingId)}
      variant='contained'
      color='success'
      startIcon={<CheckRoundedIcon />}
      busy={naming}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      sx={actionSx}
    >
      {t('pages.project.recording.create')}
    </BusyButton>
  );

  if (onlyCreate) {
    return createButton;
  }

  return (
    <Stack
      direction='row'
      sx={{ flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 3 }}
    >
      <Box sx={{ flex: '1 1 min-content' }}>
        {createButton || (
          <BusyButton
            ref={newButtonRef}
            color='inherit'
            startIcon={<AddRoundedIcon />}
            busy={creating}
            onClick={() => {
              chooseRecording(createRecording);
            }}
            sx={actionSx}
          >
            {t('pages.project.recording.new')}
          </BusyButton>
        )}
      </Box>
      <Stack direction='row' sx={{ gap: 1, ml: 'auto' }}>
        <Button
          color='inherit'
          startIcon={<EditOutlinedIcon />}
          disabled={!active}
          onClick={() => {
            setRenamingRecordingId(active?.id);
          }}
          sx={actionSx}
        >
          {t('pages.project.recording.rename')}
        </Button>
        <Button
          color='inherit'
          startIcon={<DeleteOutlineRoundedIcon />}
          disabled={!active || single}
          onClick={() => {
            setDeletingRecordingId(active?.id);
          }}
          sx={actionSx}
        >
          {t('pages.project.recording.delete')}
        </Button>
      </Stack>
    </Stack>
  );
};
