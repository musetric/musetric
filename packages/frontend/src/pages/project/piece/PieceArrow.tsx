import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import { Box, ButtonBase, type SxProps, type Theme } from '@mui/material';
import { type FC } from 'react';
import { type PieceEdge, type PieceStep } from './pieceModel.js';

export const pieceArrowWidth = 44;
export const pieceArrowDrawnHeight = 36;

export type PieceArrowProps = {
  edge: PieceEdge;
  step: PieceStep;
  height?: number;
  sx?: SxProps<Theme>;
};

export const PieceArrow: FC<PieceArrowProps> = (props) => {
  const { edge, step, height = pieceArrowWidth, sx } = props;
  const { label, onStep } = step;
  const Icon =
    edge === 'from' ? ChevronLeftRoundedIcon : ChevronRightRoundedIcon;

  return (
    <ButtonBase
      aria-label={label}
      disabled={!onStep}
      onClick={onStep}
      sx={[
        {
          flexShrink: 0,
          width: pieceArrowWidth,
          height,
          color: 'common.white',
          visibility: onStep ? 'visible' : 'hidden',
          pointerEvents: 'auto',
          touchAction: 'none',
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: 36,
          height: pieceArrowDrawnHeight,
          borderRadius: 2.25,
          border: '1px solid rgba(255, 255, 255, 0.35)',
          bgcolor: 'rgba(65, 86, 106, 0.75)',
          fontSize: 28,
          '@media (hover: hover)': {
            'button:hover > &': { bgcolor: '#4d667d' },
          },
        }}
      >
        <Icon fontSize='inherit' />
      </Box>
    </ButtonBase>
  );
};
