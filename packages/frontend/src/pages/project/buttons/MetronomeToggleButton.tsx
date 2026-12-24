import { IconButton, Stack, Tooltip } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { CompactCaption } from '../../../components/CompactCaption.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { MetronomeIcon } from '../../../icons/MetronomeIcon.js';

export const MetronomeToggleButton: FC = () => {
  const { t } = useTranslation();
  const metronomeEnabled = useEngineStore((state) => state.metronomeEnabled);
  const label = t('pages.project.detailsMode.metronome');

  return (
    <Tooltip title={label}>
      <IconButton
        size='small'
        color={metronomeEnabled ? 'primary' : 'inherit'}
        aria-label={label}
        sx={{ borderRadius: 2, px: 2, py: 1, minWidth: 48 }}
        onClick={() => {
          engine.player.setMetronomeEnabled(
            !engine.store.get().metronomeEnabled,
          );
        }}
      >
        <Stack sx={{ alignItems: 'center', gap: 0.5 }}>
          <MetronomeIcon fontSize='small' />
          <CompactCaption>
            {t('pages.project.detailsMode.metronomeCaption')}
          </CompactCaption>
        </Stack>
      </IconButton>
    </Tooltip>
  );
};
