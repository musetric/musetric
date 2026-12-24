import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import { Box, ButtonBase, Typography } from '@mui/material';
import { type FC, type RefObject, useEffect, useEffectEvent } from 'react';
import {
  type PieceEdge,
  type PieceSize,
  type PieceStep,
} from './pieceModel.js';
import { subscribeStillPress } from './subscribeStillPress.js';

const plateColor = '#41566a';
const hoveredPlateColor = '#4d667d';

const arrowSx = {
  full: { width: 32, height: 32, borderRadius: 2.25, fontSize: 24 },
  lane: { width: 26, height: 22, borderRadius: 1.75, fontSize: 20 },
} as const satisfies Record<PieceSize, object>;

export type PieceDarkProps = {
  ref: RefObject<HTMLDivElement | null>;
  edge: PieceEdge;
  step: PieceStep;
  size: PieceSize;
  arrowLift?: number;
  arrowsHidden?: boolean;
  end?: string;
};

export const PieceDark: FC<PieceDarkProps> = (props) => {
  const { ref, edge, step, size, arrowLift = 0, arrowsHidden, end } = props;
  const { label, onStep } = step;
  const Icon =
    edge === 'from' ? ChevronLeftRoundedIcon : ChevronRightRoundedIcon;

  const canStep = onStep !== undefined;
  const pressDark = useEffectEvent(() => onStep?.());

  useEffect(() => {
    const element = ref.current;
    return element && canStep
      ? subscribeStillPress(element, () => {
          pressDark();
        })
      : undefined;
  }, [ref, canStep]);

  return (
    <Box
      ref={ref}
      sx={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        [edge === 'from' ? 'left' : 'right']: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        bgcolor: 'rgba(0, 0, 0, 0.55)',
        '&[data-narrow] > button': { visibility: 'hidden' },
        '&[data-tight] > span': { visibility: 'hidden' },
        ...(onStep && {
          pointerEvents: 'auto',
          cursor: 'pointer',
          '@media (hover: hover)': {
            '&:hover': { bgcolor: 'rgba(30, 34, 40, 0.55)' },
            '&:hover > button': { bgcolor: hoveredPlateColor },
          },
        }),
      }}
    >
      <ButtonBase
        aria-label={label}
        disabled={!onStep}
        onClick={onStep}
        sx={{
          ...arrowSx[size],
          flexShrink: 0,
          border: '1px solid rgba(255, 255, 255, 0.45)',
          bgcolor: plateColor,
          color: 'common.white',
          opacity: onStep ? 1 : 0.35,
          pointerEvents: 'none',
          visibility: arrowsHidden ? 'hidden' : undefined,
          transform: `translateY(${-arrowLift}px)`,
        }}
      >
        <Icon fontSize='inherit' />
      </ButtonBase>
      {end !== undefined && (
        <Typography
          component='span'
          sx={{
            position: 'absolute',
            [edge === 'from' ? 'left' : 'right']: 4,
            fontSize: 11.5,
            fontWeight: 500,
            lineHeight: 1,
            color: 'rgba(255, 255, 255, 0.85)',
            fontVariantNumeric: 'tabular-nums',
            pointerEvents: 'none',
          }}
        >
          {end}
        </Typography>
      )}
    </Box>
  );
};
