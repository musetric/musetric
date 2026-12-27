import {
  Button,
  buttonClasses,
  type ButtonProps,
  CircularProgress,
} from '@mui/material';
import { type FC } from 'react';
import { holdWhileBusy } from './holdWhileBusy.js';

export type BusyButtonProps = Omit<ButtonProps, 'loading'> & {
  busy: boolean;
};

export const BusyButton: FC<BusyButtonProps> = (props) => {
  const { busy, onClick, children, ...button } = props;

  return (
    <Button
      {...button}
      {...holdWhileBusy(busy, onClick)}
      sx={[
        {
          [`&.${buttonClasses.disabled}[aria-busy=true]`]: {
            color: 'transparent',
          },
        },
        ...(Array.isArray(button.sx) ? button.sx : [button.sx]),
      ]}
    >
      {busy && (
        <CircularProgress
          size={16}
          sx={{ position: 'absolute', color: 'action.disabled' }}
        />
      )}
      {children}
    </Button>
  );
};
