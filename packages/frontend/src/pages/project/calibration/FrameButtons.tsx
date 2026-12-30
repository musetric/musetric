import { Box, Button } from '@mui/material';
import { type FC, type ReactNode, useRef } from 'react';
import { holdWhileBusy } from '../../../components/holdWhileBusy.js';
import { lowFrame } from './frameSizes.js';
import { usePressGuard } from './usePressGuard.js';

const getLook = (calm: boolean) => ({
  px: 1,
  height: 46,
  whiteSpace: 'nowrap',
  [lowFrame]: { fontSize: 'clamp(13px, 2.3cqw, 1rem)' },
  ...(calm && { bgcolor: 'action.selected' }),
});

export type FrameAction = {
  label: string;
  icon?: ReactNode;
  onClick: () => void;
};

export type FrameActions = {
  step: FrameAction & { stops?: boolean };
  aside?: FrameAction;
  busy?: boolean;
};

export const FrameButtons: FC<FrameActions> = (props) => {
  const { step, aside, busy = false } = props;
  const stepRef = useRef<HTMLButtonElement>(null);
  const { onClick: pressStep, ...presses } = usePressGuard(
    step.label,
    step.onClick,
  );

  return (
    <Box
      sx={{
        gridArea: 'actions',
        pt: 2,
        gap: 2,
        display: 'grid',
        gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
      }}
    >
      <Button
        ref={stepRef}
        variant={step.stops ? 'text' : 'contained'}
        size='large'
        startIcon={step.icon}
        {...presses}
        {...holdWhileBusy(busy, pressStep)}
        sx={getLook(step.stops === true)}
      >
        {step.label}
      </Button>
      {aside && (
        <Button
          size='large'
          startIcon={aside.icon}
          disabled={busy}
          onClick={() => {
            aside.onClick();
            stepRef.current?.focus();
          }}
          sx={getLook(true)}
        >
          {aside.label}
        </Button>
      )}
    </Box>
  );
};
