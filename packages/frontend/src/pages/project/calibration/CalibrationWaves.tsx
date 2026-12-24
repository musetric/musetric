import { alpha, Box } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { getOutputLatencyFrameCount } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { calibrationSuccessSeconds } from './successMotion.js';

const size = 140;
const middle = 80;
const tallest = 30;
const barStep = 3.4;
const start = 56;
const comesFrom = -20;
const widestGap = 46;
const widestSecond = 420;
const clickSeconds = 0.08;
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

const getBars = (getLevel: (seconds: number) => number, second: number) => {
  const count = Math.floor((size - start) / barStep);
  return Array.from({ length: count }, (_, index) => {
    const height = getLevel((index * barStep) / second) * tallest;
    const x = start + index * barStep;
    return height > 0.6 ? `M${x} ${middle - height}V${middle + height}` : '';
  }).join('');
};

const getPlayedLevel = (seconds: number) =>
  seconds < clickSeconds ? 1 - (0.3 * seconds) / clickSeconds : 0;

const createHeardLevel = (levels: number[]) => {
  const loudest = Math.max(0, ...levels);
  const onset = levels.findIndex((level) => level >= loudest / 2);
  return (seconds: number) =>
    levels[onset + Math.round(seconds / levelSeconds)] ?? 0;
};

export const CalibrationWaves: FC = () => {
  const { t } = useTranslation();
  const levels = useEngineStore((state) => state.calibrationHeard);
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const delay = Math.max(0, frameCount / engine.opened.sampleRate);
  const second = Math.min(widestSecond, widestGap / delay);
  const gap = delay * second;
  const end = start + gap;
  const heard = getBars(createHeardLevel(levels), second);
  const seconds = delay.toFixed(2);

  return (
    <Box
      component='svg'
      viewBox={`0 0 ${size} ${size}`}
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
            ...ripening('rgb(125,125,125)', 'rgb(112,159,115)'),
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
      <path className='rest' d={`M0 ${middle}H${size}V${size}H0Z`} />
      <path className='line' d={`M0 ${middle}H${size}`} />
      <g className='waves'>
        <g className='center'>
          <path className='ghost' d={heard} transform={`translate(${gap} 0)`} />
          <path className='played' d={getBars(getPlayedLevel, second)} />
          <g className='slide'>
            <path className='heard' d={heard} />
          </g>
          <g className='distance'>
            <path
              className='span'
              d={`M${start} 37V45M${start} 41H${end}M${end} 37V45`}
            />
            <path
              className='arrow'
              d={`M${start + 5} 37.5L${start + 1} 41L${start + 5} 44.5`}
            />
          </g>
        </g>
        <g className='distance'>
          <text className='number' x={size / 2} y={30} textAnchor='middle'>
            {t('pages.project.calibration.chip.set', { seconds })}
          </text>
        </g>
      </g>
    </Box>
  );
};
