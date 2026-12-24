import { Box } from '@mui/material';
import { getOutputLatencyFrameCount } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import {
  getBarsPath,
  getDistancePath,
  getHeardLevel,
  getPlayedLevel,
  playedColor,
  wavesMiddle,
  wavesSize,
} from './waves.js';

const place = { start: 28, second: 150 };
const played = getBarsPath(getPlayedLevel, place);
const heard = getBarsPath(getHeardLevel, place);

export const CalibrationHandWaves: FC = () => {
  const { t } = useTranslation();
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const delay = frameCount / engine.opened.sampleRate;
  const gap = delay * place.second;
  const seconds = delay.toFixed(2);

  return (
    <Box
      component='svg'
      viewBox={`0 0 ${wavesSize} ${wavesSize}`}
      role='img'
      aria-label={t('pages.project.calibration.byHand.waves', { seconds })}
      sx={{ fill: 'none', strokeLinecap: 'round' }}
    >
      <Box
        component='path'
        d={`M0 ${wavesMiddle}H${wavesSize}`}
        sx={(theme) => ({ stroke: theme.palette.text.primary, opacity: 0.18 })}
      />
      <path d={played} stroke={playedColor} strokeWidth={2.6} />
      <Box
        component='path'
        d={heard}
        transform={`translate(${gap} 0)`}
        sx={(theme) => ({
          stroke: theme.palette.primary.main,
          strokeWidth: 1.5,
        })}
      />
      <Box
        component='path'
        d={getDistancePath(place.start, place.start + gap)}
        sx={(theme) => ({
          stroke: theme.palette.text.primary,
          strokeWidth: 1.3,
        })}
      />
      <Box
        component='text'
        x={wavesSize / 2}
        y={30}
        textAnchor='middle'
        sx={(theme) => ({
          fill: theme.palette.text.primary,
          fontSize: 13,
          fontWeight: 500,
          fontVariantNumeric: 'tabular-nums',
        })}
      >
        {t('pages.project.calibration.chip.set', { seconds })}
      </Box>
    </Box>
  );
};
