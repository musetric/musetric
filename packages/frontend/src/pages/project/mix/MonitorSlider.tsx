import { Typography } from '@mui/material';
import { mostVoicePercent } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { MixBar } from './MixBar.js';

const balancePercent = 100;

export const MonitorSlider: FC = () => {
  const { t } = useTranslation();
  const level = useEngineStore((state) => state.monitorLevel);
  const balance = useEngineStore((state) => state.monitorBalance);
  const label = t('pages.project.mix.monitor');

  return (
    <MixBar
      heading={
        <Typography variant='subtitle2' sx={{ color: 'text.primary' }}>
          {label}
        </Typography>
      }
      label={label}
      percent={Math.round((level / balance) * balancePercent)}
      mostPercent={mostVoicePercent}
      warnsAboveMiddle
      onChange={(percent) => {
        engine.monitoring.setLevel((balance * percent) / balancePercent);
      }}
    />
  );
};
