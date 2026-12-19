import { Typography } from '@mui/material';
import { mostVoicePercent } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { MixBar } from './MixBar.js';

export const MonitorSlider: FC = () => {
  const { t } = useTranslation();
  const percent = useEngineStore((state) => state.monitorPercent);
  const label = t('pages.project.mix.monitor');

  return (
    <MixBar
      heading={
        <Typography variant='subtitle2' sx={{ color: 'text.primary' }}>
          {label}
        </Typography>
      }
      label={label}
      percent={Math.round(percent)}
      mostPercent={mostVoicePercent}
      warnsAboveMiddle
      onChange={(next) => {
        engine.monitoring.setPercent(next);
      }}
    />
  );
};
