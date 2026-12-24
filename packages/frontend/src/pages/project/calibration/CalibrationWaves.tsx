import { alpha, Box } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { getOutputLatencyFrameCount } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { calibrationSuccessSeconds } from './successMotion.js';
import {
  getBarsPath,
  getDistancePath,
  getHeardLevel,
  getPlayedLevel,
  type LevelAt,
  playedColor,
  wavesMiddle,
  wavesSize,
} from './waves.js';

const start = 56;
const comesFrom = -20;
const widestGap = 46;
const widestSecond = 420;
const levelSeconds = 0.01;

const come = keyframes`
  0% { opacity: 0; }
  12%, 100% { opacity: 1; }
`;

const center = keyframes`
  0%, 46% { transform: translateX(${comesFrom}px); animation-timing-function: ease-in-out; }
  82%, 100% { transform: none; }
`;

const grow = keyframes`
  0%, 14% { transform: scaleX(0); animation-timing-function: ease-in-out; }
  34%, 100% { transform: none; }
`;

const appear = keyframes`
  0%, 20% { opacity: 0; }
  34%, 100% { opacity: 1; }
`;

const leave = keyframes`
  0%, 46% { opacity: 0; }
  50%, 100% { opacity: 1; }
`;

const slide = keyframes`
  0%, 46% { transform: translateX(var(--gap)); animation-timing-function: ease-in-out; }
  82%, 100% { transform: none; }
`;

const ripen = keyframes`
  0%, 80% { color: var(--before); }
  92%, 100% { color: var(--after); }
`;

const createHeardLevel = (levels: number[]): LevelAt => {
  if (levels.length === 0) {
    return getHeardLevel;
  }
  const loudest = Math.max(0, ...levels);
  const onset = levels.findIndex((level) => level >= loudest / 2);
  return (seconds) => levels[onset + Math.round(seconds / levelSeconds)] ?? 0;
};

export const CalibrationWaves: FC = () => {
  const { t } = useTranslation();
  const levels = useEngineStore((state) => state.calibrationHeard);
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const delay = Math.max(0, frameCount / engine.opened.sampleRate);
  const second = Math.min(widestSecond, widestGap / delay);
  const gap = delay * second;
  const end = start + gap;
  const heard = getBarsPath(createHeardLevel(levels), { start, second });
  const seconds = delay.toFixed(2);

  return (
    <Box
      component='svg'
      viewBox={`0 0 ${wavesSize} ${wavesSize}`}
      role='img'
      aria-label={t('pages.project.calibration.waves.label', { seconds })}
      sx={(theme) => {
        const motion = `${calibrationSuccessSeconds}s linear both`;
        const { primary, success, text } = theme.palette;
        const ripening = (before: string, after: string) => ({
          '--before': before,
          '--after': after,
          color: after,
          animation: `${ripen} ${motion}`,
        });
        return {
          '--gap': `${gap}px`,
          fill: 'none',
          stroke: 'currentColor',
          strokeLinecap: 'round',
          '& .rest': {
            ...ripening(alpha(primary.main, 0.16), alpha(success.main, 0.28)),
            fill: 'currentColor',
            stroke: 'none',
          },
          '& .line': { color: alpha(text.primary, 0.18) },
          '& .waves': { animation: `${come} ${motion}` },
          '& .center': { animation: `${center} ${motion}` },
          '& .played': {
            ...ripening(playedColor, 'rgb(112,159,115)'),
            strokeWidth: 2.6,
          },
          '& .ghost': {
            color: alpha(primary.main, 0.25),
            strokeWidth: 1.6,
            animation: `${leave} ${motion}`,
          },
          '& .slide': { animation: `${slide} ${motion}` },
          '& .heard': {
            ...ripening(primary.main, success.main),
            strokeWidth: 1.5,
          },
          '& .distance': {
            ...ripening(text.primary, success.main),
            strokeWidth: 1.3,
          },
          '& .span': {
            transformOrigin: `${start}px 0`,
            animation: `${grow} ${motion}`,
          },
          '& .arrow': { animation: `${leave} ${motion}` },
          '& .number': {
            fill: 'currentColor',
            stroke: 'none',
            fontSize: 13,
            fontWeight: 500,
            fontVariantNumeric: 'tabular-nums',
            animation: `${appear} ${motion}`,
          },
          '@media (prefers-reduced-motion: reduce)': {
            '& *': { animation: 'none !important' },
          },
        };
      }}
    >
      <path
        className='rest'
        d={`M0 ${wavesMiddle}H${wavesSize}V${wavesSize}H0Z`}
      />
      <path className='line' d={`M0 ${wavesMiddle}H${wavesSize}`} />
      <g className='waves'>
        <g className='center'>
          <path className='ghost' d={heard} transform={`translate(${gap} 0)`} />
          <path
            className='played'
            d={getBarsPath(getPlayedLevel, { start, second })}
          />
          <g className='slide'>
            <path className='heard' d={heard} />
          </g>
          <g className='distance'>
            <path className='span' d={getDistancePath(start, end)} />
            <path
              className='arrow'
              d={`M${start + 5} 37.5L${start + 1} 41L${start + 5} 44.5`}
            />
          </g>
        </g>
        <g className='distance'>
          <text className='number' x={wavesSize / 2} y={30} textAnchor='middle'>
            {t('pages.project.calibration.chip.set', { seconds })}
          </text>
        </g>
      </g>
    </Box>
  );
};
