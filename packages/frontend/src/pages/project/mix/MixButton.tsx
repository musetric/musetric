import TuneRoundedIcon from '@mui/icons-material/TuneRounded';
import { Box, IconButton, Stack, Tooltip } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { CompactCaption } from '../../../components/CompactCaption.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

export const MixButton: FC = () => {
  const { t } = useTranslation();
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );
  const mixChanged = useEngineStore((state) =>
    Object.values(state.trackVolumes).some((volume) => volume !== 1),
  );
  const setMixAnchorEl = useProjectStore((state) => state.setMixAnchorEl);
  const setMixButtonEl = useProjectStore((state) => state.setMixButtonEl);
  const label = t('pages.project.mix.title');

  return (
    <Tooltip title={label}>
      <Box>
        <IconButton
          ref={setMixButtonEl}
          size='small'
          disabled={realtimeFailed}
          color={mixChanged ? 'primary' : 'inherit'}
          aria-label={label}
          sx={{ borderRadius: 2, px: 2, py: 1, minWidth: 48 }}
          onClick={(event) => {
            setMixAnchorEl(event.currentTarget);
          }}
        >
          <Stack sx={{ alignItems: 'center', gap: 0.5 }}>
            <TuneRoundedIcon fontSize='small' />
            <CompactCaption>{label}</CompactCaption>
          </Stack>
        </IconButton>
      </Box>
    </Tooltip>
  );
};
