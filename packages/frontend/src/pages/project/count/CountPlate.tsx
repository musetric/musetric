import { Box, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC, useEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { getRunUpFigure, getRunUpShare, type RunUp } from './runUp.js';

const viewSize = 120;
const radius = 52;
const ringLength = 2 * Math.PI * radius;

const land = keyframes`
  from { opacity: 0.6; transform: scale(1.25); }
`;

const readSeconds = () =>
  engine.position.readClock() / engine.opened.sampleRate;

export type CountPlateProps = {
  runUp: RunUp;
  words?: string;
};

export const CountPlate: FC<CountPlateProps> = (props) => {
  const { runUp, words } = props;
  const ringRef = useRef<SVGCircleElement>(null);
  const figure = useEngineClock((clock) =>
    getRunUpFigure(runUp, clock / engine.opened.sampleRate),
  );

  useEffect(() => {
    const draw = () => {
      const share = getRunUpShare(runUp, readSeconds());
      ringRef.current?.style.setProperty(
        'stroke-dashoffset',
        `${ringLength * (1 - share)}`,
      );
    };
    draw();
    return engine.position.subscribe(draw);
  }, [runUp]);

  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 1,
        maxWidth: '100%',
        pointerEvents: 'none',
      }}
    >
      <Box
        role='timer'
        aria-live='assertive'
        sx={{ position: 'relative', width: 56, height: 56, flexShrink: 0 }}
      >
        <Box
          component='svg'
          viewBox={`0 0 ${viewSize} ${viewSize}`}
          aria-hidden
          sx={{
            display: 'block',
            width: '100%',
            height: '100%',
            transform: 'rotate(-90deg)',
          }}
        >
          <Box
            component='circle'
            cx={viewSize / 2}
            cy={viewSize / 2}
            r={radius}
            sx={{
              fill: 'rgba(18, 18, 18, 0.94)',
              stroke: 'rgba(255, 255, 255, 0.16)',
              strokeWidth: 8,
            }}
          />
          <Box
            component='circle'
            ref={ringRef}
            cx={viewSize / 2}
            cy={viewSize / 2}
            r={radius}
            strokeDasharray={ringLength}
            sx={(theme) => ({
              fill: 'none',
              stroke: theme.palette.error.main,
              strokeWidth: 8,
            })}
          />
        </Box>
        <Typography
          key={figure}
          component='b'
          sx={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 28,
            fontWeight: 500,
            lineHeight: 1,
            fontVariantNumeric: 'tabular-nums',
            animation: `${land} 220ms cubic-bezier(0.2, 0, 0, 1)`,
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        >
          {figure}
        </Typography>
      </Box>
      {words && (
        <Typography
          sx={{
            maxWidth: 'min(88%, 480px)',
            px: 2.5,
            py: 1,
            borderRadius: 2,
            backgroundColor: 'rgba(18, 18, 18, 0.82)',
            fontSize: 15,
            fontWeight: 500,
            lineHeight: '20px',
            textAlign: 'center',
          }}
        >
          {words}
        </Typography>
      )}
    </Box>
  );
};
