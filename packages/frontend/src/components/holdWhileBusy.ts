import { buttonBaseClasses } from '@mui/material';
import { type MouseEventHandler } from 'react';

type Press = MouseEventHandler<HTMLButtonElement>;

export const holdWhileBusy = (busy: boolean, onClick: Press | undefined) =>
  busy
    ? {
        className: buttonBaseClasses.disabled,
        'aria-busy': true,
        'aria-disabled': true,
        onClick: ((event) => {
          event.preventDefault();
        }) satisfies Press,
      }
    : { onClick };
