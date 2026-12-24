import { alpha, Box, type Theme } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import {
  type CalibrationClick,
  recordingLatencyCalibrationClickCount,
} from '@musetric/engine';
import { type FC, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { getLastJudgedClick } from './clicks.js';
import { calibrationSuccessSeconds } from './successMotion.js';
import {
  type CalibrationFailure,
  type CalibrationPhase,
} from './useCalibrationFlow.js';

const size = 200;
const center = 100;
const arcRadius = 88;
const innerRadius = 70;
const arcGapDegrees = 7;
const flashMs = 650;
const wavePeriod = 70;

const pulse = keyframes`
  50% {
    opacity: 0.35;
  }
`;

const drift = keyframes`
  to {
    transform: translateX(-${wavePeriod}px);
  }
`;

const close = keyframes`
  0%, 78% {
    opacity: 0;
  }
  92%, 100% {
    opacity: 1;
  }
`;

const spread = keyframes`
  0%, 78% {
    transform: none;
    opacity: 0;
  }
  80% {
    opacity: 0.7;
  }
  100% {
    transform: scale(1.14);
    opacity: 0;
  }
`;

const shake = keyframes`
  20% {
    transform: translateX(-6px);
  }
  45% {
    transform: translateX(5px);
  }
  70% {
    transform: translateX(-3px);
  }
`;

const toss = keyframes`
  30% {
    transform: translateY(-16px);
  }
  60% {
    transform: translateY(9px);
  }
  100% {
    transform: translateY(-6px);
  }
`;

const getWavePath = (height: number) =>
  `M-40 0 q${wavePeriod / 4} ${-height} ${wavePeriod / 2} 0 ${Array.from(
    { length: 8 },
    () => `t${wavePeriod / 2} 0`,
  ).join(' ')} V200 H-40 Z`;

type FailureCause = {
  level: number;
  color: 'warning' | 'error';
  needed?: number;
  restless?: boolean;
};

type FailureLook = {
  cause?: FailureCause;
};

const failureLooks: Partial<Record<CalibrationPhase, FailureLook>> = {
  silent: { cause: { level: 0.05, color: 'error' } },
  quiet: { cause: { level: 0.2, color: 'warning', needed: 0.42 } },
  noisy: { cause: { level: 0.62, color: 'warning', restless: true } },
  unsteady: { cause: { level: 0.3, color: 'warning' } },
  failed: {},
} satisfies Record<CalibrationFailure, FailureLook>;

const toHeight = (level: number) =>
  center + innerRadius - level * 2 * innerRadius;

const toPoint = (degrees: number) => {
  const radians = (degrees * Math.PI) / 180;
  return `${center + arcRadius * Math.cos(radians)} ${center + arcRadius * Math.sin(radians)}`;
};

const getArcPath = (index: number, count: number) => {
  const span = 360 / count;
  const from = -90 + index * span + arcGapDegrees;
  const to = -90 + (index + 1) * span - arcGapDegrees;
  return `M ${toPoint(from)} A ${arcRadius} ${arcRadius} 0 0 1 ${toPoint(to)}`;
};

const getClickColor = (theme: Theme, click: CalibrationClick) => {
  const colors: Record<CalibrationClick, string> = {
    pending: alpha(theme.palette.text.primary, 0.14),
    clear: theme.palette.success.main,
    faint: theme.palette.warning.main,
    stray: theme.palette.warning.main,
    missed: theme.palette.error.main,
  };
  return colors[click];
};

type ClickLine = { strokeWidth: number; strokeDasharray?: string };

const dottedLine: ClickLine = { strokeWidth: 5, strokeDasharray: '0 13' };

const clickLines: Record<CalibrationClick, ClickLine> = {
  pending: { strokeWidth: 8 },
  clear: { strokeWidth: 8 },
  faint: { strokeWidth: 3 },
  stray: { strokeWidth: 3 },
  missed: dottedLine,
};

const getClickLine = (click: CalibrationClick, failed: boolean) =>
  failed && click === 'pending' ? dottedLine : clickLines[click];

const pendingClicks: CalibrationClick[] = Array.from(
  { length: recordingLatencyCalibrationClickCount },
  () => 'pending',
);

const useClickFlash = (clicks: CalibrationClick[]) => {
  const [flash, setFlash] = useState<CalibrationClick>();
  const judgedCountRef = useRef(0);
  useEffect(() => {
    const count = clicks.filter((click) => click !== 'pending').length;
    const previous = judgedCountRef.current;
    judgedCountRef.current = count;
    const last = getLastJudgedClick(clicks);
    if (count <= previous || !last) {
      return undefined;
    }
    setFlash(last);
    const timeout = window.setTimeout(() => {
      setFlash(undefined);
    }, flashMs);
    return () => {
      window.clearTimeout(timeout);
    };
  }, [clicks]);
  return flash;
};

export type CalibrationGaugeProps = {
  phase: CalibrationPhase;
  figure: ReactNode;
};

export const CalibrationGauge: FC<CalibrationGaugeProps> = (props) => {
  const { phase, figure } = props;
  const { t } = useTranslation();
  const clicks = useEngineStore((state) => state.calibrationClicks);
  const clickIndex = useEngineStore((state) => state.calibrationClickIndex);
  const level = useEngineStore((state) => state.calibrationLevel);
  const flash = useClickFlash(clicks);
  const measuring = phase === 'measuring';
  const shownClicks =
    phase === 'ask' || clicks.length === 0 ? pendingClicks : clicks;
  const arcs = phase === 'byHand' ? [] : shownClicks;
  const judged = shownClicks.filter((click) => click !== 'pending').length;
  const failure = failureLooks[phase];
  const cause = failure?.cause;

  return (
    <Box
      {...(phase !== 'byHand' && {
        role: 'progressbar',
        'aria-label': t('pages.project.calibration.listening.label'),
        'aria-valuemin': 0,
        'aria-valuemax': shownClicks.length,
        'aria-valuenow': judged,
      })}
      sx={{
        position: 'relative',
        height: '100%',
        maxHeight: 300,
        aspectRatio: '1',
        my: 'auto',
        ...(failure && { animation: `${shake} 450ms ease-out` }),
        '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
      }}
    >
      <Box
        sx={(theme) => ({
          position: 'absolute',
          inset: `${((center - innerRadius) / size) * 100}%`,
          borderRadius: '50%',
          overflow: 'hidden',
          bgcolor: alpha(theme.palette.text.primary, 0.05),
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          opacity: measuring ? 0.3 : 1,
          transition: 'opacity 300ms',
          '& > svg': { width: '100%', height: '100%' },
        })}
      >
        {figure}
      </Box>
      <Box
        component='svg'
        viewBox={`0 0 ${size} ${size}`}
        aria-hidden
        sx={(theme) => ({
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          overflow: 'visible',
          pointerEvents: 'none',
          '& .arc': {
            fill: 'none',
            strokeLinecap: 'round',
            transition: 'stroke 250ms',
          },
          '& .listening': {
            stroke: theme.palette.primary.main,
            animation: `${pulse} 1s ease-in-out infinite`,
          },
          '& .wave': {
            animation: `${drift} 1.6s linear infinite`,
            transition: 'fill 250ms',
          },
          '& .restless': {
            animation: `${toss} 900ms ease-in-out infinite alternate`,
          },
          '& .restless .wave': { animationDuration: '500ms' },
          '& .needed': {
            fill: 'none',
            stroke: alpha(theme.palette.text.primary, 0.7),
            strokeWidth: 1.2,
            strokeDasharray: '4 4',
          },
          '& .plain': {
            fill: 'none',
            stroke: getClickColor(theme, 'pending'),
            strokeWidth: 8,
          },
          '& .closed, & .spread': {
            fill: 'none',
            stroke: theme.palette.success.main,
            strokeWidth: 8,
            animation: `${close} ${calibrationSuccessSeconds}s linear both`,
          },
          '& .spread': {
            strokeWidth: 3,
            opacity: 0,
            transformOrigin: 'center',
            animationName: `${spread}`,
          },
          '@media (prefers-reduced-motion: reduce)': {
            '& .listening, & .wave, & .restless, & .closed, & .spread': {
              animation: 'none',
            },
          },
        })}
      >
        <defs>
          <clipPath id='calibration-gauge-inner'>
            <circle cx={center} cy={center} r={innerRadius} />
          </clipPath>
        </defs>
        {measuring && (
          <g clipPath='url(#calibration-gauge-inner)'>
            <g transform={`translate(0 ${toHeight(level)})`}>
              <Box
                component='path'
                className='wave'
                d={getWavePath(7)}
                sx={(theme) => ({
                  fill: flash
                    ? alpha(getClickColor(theme, flash), 0.6)
                    : alpha(theme.palette.primary.main, 0.35),
                })}
              />
            </g>
          </g>
        )}
        {cause && (
          <g clipPath='url(#calibration-gauge-inner)'>
            <g transform={`translate(0 ${toHeight(cause.level)})`}>
              <g className={cause.restless ? 'restless' : undefined}>
                <Box
                  component='path'
                  className='wave'
                  d={getWavePath(cause.restless ? 13 : 7)}
                  sx={(theme) => ({
                    fill: alpha(theme.palette[cause.color].main, 0.32),
                  })}
                />
              </g>
            </g>
            {cause.needed !== undefined && (
              <path
                className='needed'
                d={`M${center - innerRadius} ${toHeight(cause.needed)}h${2 * innerRadius}`}
              />
            )}
          </g>
        )}
        {phase === 'byHand' && (
          <circle className='plain' cx={center} cy={center} r={arcRadius} />
        )}
        {arcs.map((click, index) => (
          <Box
            key={index}
            component='path'
            className={
              measuring && click === 'pending' && index === clickIndex
                ? 'arc listening'
                : 'arc'
            }
            d={getArcPath(index, arcs.length)}
            {...getClickLine(click, failure !== undefined)}
            sx={(theme) => ({ stroke: getClickColor(theme, click) })}
          />
        ))}
        {phase === 'done' && (
          <>
            <circle className='spread' cx={center} cy={center} r={arcRadius} />
            <circle className='closed' cx={center} cy={center} r={arcRadius} />
          </>
        )}
      </Box>
    </Box>
  );
};
