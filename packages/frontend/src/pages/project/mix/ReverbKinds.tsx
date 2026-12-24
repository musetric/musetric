import { ToggleButton, ToggleButtonGroup } from '@mui/material';
import { type MonitorReverb } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playHaptic } from '../haptics.js';

export const ReverbKinds: FC = () => {
  const { t } = useTranslation();
  const reverb = useEngineStore((state) => state.monitorReverb);

  return (
    <ToggleButtonGroup
      exclusive
      size='small'
      color='primary'
      aria-label={t('pages.project.mix.reverbKind.label')}
      value={reverb.kind}
      onChange={(_, kind: MonitorReverb['kind'] | null) => {
        if (kind) {
          playHaptic('detent');
          engine.monitoring.setReverb({ ...reverb, kind });
        }
      }}
      sx={{
        '& .MuiToggleButton-root': {
          px: 2,
          py: 0,
          typography: 'caption',
          lineHeight: '24px',
          textTransform: 'none',
        },
      }}
    >
      <ToggleButton value='room'>
        {t('pages.project.mix.reverbKind.room')}
      </ToggleButton>
      <ToggleButton value='plate'>
        {t('pages.project.mix.reverbKind.plate')}
      </ToggleButton>
      <ToggleButton value='hall'>
        {t('pages.project.mix.reverbKind.hall')}
      </ToggleButton>
    </ToggleButtonGroup>
  );
};
