import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { alpha, Box, Button, Tooltip } from '@mui/material';
import {
  getActiveRecording,
  isRecording,
  isTakeWriting,
} from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { CompactCaption } from '../../../components/CompactCaption.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import {
  pictureLabelHeight,
  pictureLabelMaxWidth,
  pictureLabelMinWidth,
} from '../visualization/pictureLabel.js';
import { useKeepFromGestures } from './useKeepFromGestures.js';

export const RecordingPicker: FC = () => {
  const { t } = useTranslation();
  const keepFromGestures = useKeepFromGestures();
  const active = useEngineStore(getActiveRecording);
  const recording = useEngineStore(isRecording);
  const writing = useEngineStore(isTakeWriting);
  const listAnchorEl = useProjectStore((state) => state.recordingListAnchorEl);
  const setListAnchorEl = useProjectStore(
    (state) => state.setRecordingListAnchorEl,
  );

  if (!active) {
    return undefined;
  }

  const getTitle = () => {
    if (writing) {
      return t('pages.project.recording.locked', { name: active.name });
    }
    return recording ? '' : t('pages.project.recording.choose');
  };

  return (
    <Tooltip title={getTitle()}>
      <Box
        ref={keepFromGestures}
        component='span'
        sx={{ display: 'inline-flex', minWidth: 0 }}
      >
        <Button
          size='small'
          disabled={recording}
          aria-label={
            writing
              ? t('pages.project.recording.recordingInto', {
                  name: active.name,
                })
              : undefined
          }
          aria-haspopup='menu'
          aria-expanded={listAnchorEl !== undefined}
          endIcon={writing ? undefined : <ExpandMoreRoundedIcon />}
          onClick={(event) => {
            setListAnchorEl(event.currentTarget);
          }}
          sx={(theme) => ({
            backgroundColor: alpha(theme.palette.common.black, 0.8),
            border: 1,
            borderColor: 'divider',
            minWidth: pictureLabelMinWidth,
            maxWidth: pictureLabelMaxWidth,
            height: pictureLabelHeight,
            justifyContent: 'flex-start',
            '& .MuiButton-endIcon': { ml: 'auto', pl: 0.25 },
            px: 0.75,
            borderRadius: 1,
            color: theme.palette.text.primary,
            '&.Mui-disabled': writing
              ? { color: theme.palette.error.light }
              : undefined,
            '@media (any-pointer: coarse)': {
              '&::after': {
                content: '""',
                position: 'absolute',
                inset: '-10px 0',
              },
            },
          })}
        >
          {writing && (
            <Box
              sx={{
                width: 6,
                height: 6,
                mr: 0.75,
                flexShrink: 0,
                borderRadius: '50%',
                bgcolor: 'error.main',
              }}
            />
          )}
          <CompactCaption sx={{ fontWeight: 600 }}>
            {active.name}
          </CompactCaption>
        </Button>
      </Box>
    </Tooltip>
  );
};
