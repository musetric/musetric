import { Box, TextField } from '@mui/material';
import { api } from '@musetric/api';
import { type FC, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { useRenameRecording } from './recordingChange.js';
import { getRecordingNameFormId } from './recordingNameForm.js';

export type RecordingNameFieldProps = {
  recording: api.recording.Item;
};

export const RecordingNameField: FC<RecordingNameFieldProps> = (props) => {
  const { recording } = props;
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const setRenamingRecordingId = useProjectStore(
    (state) => state.setRenamingRecordingId,
  );
  const edited = useRenameRecording(projectId);
  const [draft, setDraft] = useState(recording.name);
  const [error, setError] = useState<string>();
  const cancelledRef = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);

  useLayoutEffect(() => {
    if (error) {
      formRef.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [error]);

  const findProblem = (name: string): string | undefined => {
    if (!name) {
      return t('pages.project.recording.nameEmpty');
    }
    const lowered = name.toLowerCase();
    const isTaken = engine.store
      .get()
      .recordings.some(
        (other) =>
          other.id !== recording.id && other.name.toLowerCase() === lowered,
      );
    if (isTaken) {
      return t('pages.project.recording.nameTaken');
    }
    return undefined;
  };

  const save = () => {
    if (edited.isPending || cancelledRef.current) {
      return;
    }
    const name = draft.trim();
    if (name === recording.name) {
      setRenamingRecordingId(undefined);
      return;
    }
    const problem = findProblem(name);
    if (problem) {
      setError(problem);
      return;
    }
    edited.mutate(
      { recordingId: recording.id, name },
      {
        onSuccess: () => {
          setRenamingRecordingId(undefined);
        },
        onError: () => {
          setError(
            findProblem(name) ?? t('pages.project.recording.nameFailed'),
          );
        },
      },
    );
  };

  return (
    <Box
      component='form'
      ref={formRef}
      id={getRecordingNameFormId(recording.id)}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <TextField
        variant='standard'
        size='small'
        fullWidth
        autoFocus
        value={draft}
        error={error !== undefined}
        helperText={error}
        slotProps={{
          input: {
            readOnly: edited.isPending,
            sx: {
              typography: 'body2',
              color: edited.isPending ? 'text.disabled' : 'text.primary',
            },
          },
          htmlInput: {
            maxLength: api.recording.nameMaxLength,
            'aria-label': t('pages.project.recording.name'),
          },
        }}
        sx={{ pr: 3 }}
        onFocus={(event) => {
          event.target.select();
        }}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(undefined);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') {
            cancelledRef.current = true;
            setRenamingRecordingId(undefined);
          }
        }}
        onBlur={() => {
          if (findProblem(draft.trim())) {
            cancelledRef.current = true;
            setRenamingRecordingId(undefined);
            return;
          }
          save();
        }}
      />
    </Box>
  );
};
