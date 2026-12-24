import { alpha, Box } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC } from 'react';

const pass = keyframes`
  to {
    transform: translateX(100%);
  }
`;

const fadeOut = keyframes`
  to {
    opacity: 0;
  }
`;

const passLight = 0.24;
const newPassLight = 0.42;
const edgeLight = 0.3;

export type PlacesGlintProps = {
  fresh: boolean;
  onEnd: () => void;
};

export const PlacesGlint: FC<PlacesGlintProps> = (props) => {
  const { fresh, onEnd } = props;
  const light = fresh ? newPassLight : passLight;

  return (
    <Box
      component='span'
      sx={{
        position: 'absolute',
        inset: 0,
        borderRadius: 'inherit',
        overflow: 'hidden',
        pointerEvents: 'none',
      }}
    >
      <Box
        component='span'
        onAnimationEnd={onEnd}
        sx={(theme) => ({
          position: 'absolute',
          inset: 0,
          background: `linear-gradient(100deg, transparent 25%, ${alpha(theme.palette.common.white, light)} 50%, transparent 75%)`,
          transform: 'translateX(-100%)',
          animation: `${pass} 1.1s 0.25s ease-in-out 2 both`,
          '@media (prefers-reduced-motion: reduce)': {
            borderRadius: 'inherit',
            background: 'none',
            boxShadow: `inset 0 0 0 1.5px ${alpha(theme.palette.common.white, light + edgeLight)}`,
            transform: 'none',
            animation: `${fadeOut} 4s step-end forwards`,
          },
        })}
      />
    </Box>
  );
};
