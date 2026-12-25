import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { alpha, Box, Button, SvgIcon, Tooltip } from '@mui/material';
import {
  getActiveRecording,
  isRecording,
  isTakeWriting,
} from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { CompactCaption } from '../../../components/CompactCaption.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { pictureLabelHeight } from '../visualization/pictureLabel.js';
import { useKeepFromGestures } from './useKeepFromGestures.js';

const labelWidth = 108;

export const RecordingPicker: FC = () => {
  const { t } = useTranslation();
  const keepFromGestures = useKeepFromGestures();
  const active = useEngineStore(getActiveRecording);
  const recording = useEngineStore(isRecording);
  const writing = useEngineClock((clock, state) => isTakeWriting(state, clock));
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
        sx={{ display: 'inline-flex', flexShrink: 0 }}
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
          aria-haspopup='dialog'
          aria-expanded={listAnchorEl !== undefined}
          endIcon={
            writing ? (
              <SvgIcon color='error'>
                <circle cx='12' cy='12' r='5' />
              </SvgIcon>
            ) : (
              <ExpandMoreRoundedIcon />
            )
          }
          onClick={(event) => {
            setListAnchorEl(event.currentTarget);
          }}
          sx={(theme) => ({
            backgroundColor: alpha(theme.palette.common.black, 0.8),
            border: 1,
            borderColor: 'divider',
            width: labelWidth,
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
          <CompactCaption sx={{ fontWeight: 600 }}>
            {active.name}
          </CompactCaption>
        </Button>
      </Box>
    </Tooltip>
  );
};
