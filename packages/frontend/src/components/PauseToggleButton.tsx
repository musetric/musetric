import { Box, IconButton, Stack, Tooltip } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { CompactCaption } from './CompactCaption.js';
import { holdWhileBusy } from './holdWhileBusy.js';

export type PauseToggleButtonProps = {
  paused: boolean;
  disabled?: boolean;
  busy: boolean;
  label: string;
  caption: string;
  icon: ReactNode;
  onToggle: () => void;
};

export const PauseToggleButton: FC<PauseToggleButtonProps> = (props) => {
  const { paused, disabled, busy, label, caption, icon, onToggle } = props;

  return (
    <Tooltip title={label}>
      <Box>
        <IconButton
          size='small'
          disabled={disabled}
          color={paused ? 'primary' : 'inherit'}
          aria-label={label}
          sx={{ borderRadius: 2, px: 2, py: 1 }}
          {...holdWhileBusy(busy, onToggle)}
        >
          <Stack sx={{ alignItems: 'center', gap: 0.5 }}>
            {icon}
            <CompactCaption>{caption}</CompactCaption>
          </Stack>
        </IconButton>
      </Box>
    </Tooltip>
  );
};
