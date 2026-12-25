import { Typography } from '@mui/material';
import { type EngineState } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';

const getSecondsLeft = (clock: number, state: EngineState): number => {
  const { range, tempoRatio } = state;
  if (!range) {
    return 0;
  }
  const frames = range.toFrame - Math.max(range.fromFrame, clock);
  const seconds = frames / engine.opened.sampleRate / tempoRatio;
  return Math.max(0, Math.ceil(seconds));
};

export const LoopSecondsLeft: FC = () => {
  const { t } = useTranslation();
  const seconds = useEngineClock(getSecondsLeft);

  return (
    <Typography
      component='span'
      sx={{
        color: 'error.light',
        fontSize: 17,
        fontWeight: 600,
        fontVariantNumeric: 'tabular-nums',
        whiteSpace: 'nowrap',
      }}
    >
      {t('pages.project.loop.secondsLeft', { seconds })}
    </Typography>
  );
};
