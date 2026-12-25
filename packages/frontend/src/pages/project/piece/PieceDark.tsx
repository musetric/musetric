import { Box } from '@mui/material';
import { type FC, type RefObject, useEffect, useEffectEvent } from 'react';
import { subscribeStillPress } from './subscribeStillPress.js';

export type PieceDarkProps = {
  ref: RefObject<HTMLDivElement | null>;
  drawn: boolean;
  onStep?: () => void;
};

export const PieceDark: FC<PieceDarkProps> = (props) => {
  const { ref, drawn, onStep } = props;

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
        inset: 0,
        willChange: 'transform',
        bgcolor: drawn ? undefined : 'rgba(0, 0, 0, 0.55)',
        ...(canStep && {
          pointerEvents: 'auto',
          cursor: 'pointer',
          '@media (hover: hover)': {
            '&:hover': {
              bgcolor: drawn
                ? 'rgba(255, 255, 255, 0.05)'
                : 'rgba(30, 34, 40, 0.55)',
            },
          },
        }),
      }}
    />
  );
};
