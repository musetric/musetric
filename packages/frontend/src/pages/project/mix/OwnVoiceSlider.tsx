import { Typography } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playHaptic } from '../haptics.js';
import { MixBar } from './MixBar.js';
import { MuteButton } from './MuteButton.js';
import { ownVoice } from './ownVoice.js';

export const OwnVoiceSlider: FC = () => {
  const { t } = useTranslation();
  const percent = useEngineStore((state) => state.monitorPercent);
  const label = t('pages.project.mix.ownVoice');

  return (
    <MixBar
      heading={
        <Typography variant='subtitle2' sx={{ color: 'text.primary' }}>
          {label}
        </Typography>
      }
      action={
        <MuteButton
          muted={percent === 0}
          onClick={() => {
            playHaptic('detent');
            ownVoice.toggle();
          }}
        />
      }
      label={t('pages.project.mix.trackVolume', { name: label })}
      percent={Math.round(percent)}
      onPress={engine.monitoring.rememberPercent}
      onChange={ownVoice.setPercent}
    />
  );
};
