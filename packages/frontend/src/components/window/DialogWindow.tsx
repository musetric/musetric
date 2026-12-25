import { Box, Dialog } from '@mui/material';
import {
  type FC,
  type KeyboardEventHandler,
  type ReactNode,
  type SubmitEventHandler,
} from 'react';
import { WindowHead, type WindowHeadProps } from './WindowHead.js';
import { dialogInsets } from './windowSizes.js';

export type DialogWindowProps = WindowHeadProps & {
  open: boolean;
  onSubmit?: SubmitEventHandler;
  onKeyDown?: KeyboardEventHandler;
  children: ReactNode;
};

export const DialogWindow: FC<DialogWindowProps> = (props) => {
  const { open, onSubmit, onKeyDown, children, ...head } = props;
  const { title, closeDisabled, onClose } = head;

  return (
    <Dialog
      open={open}
      onClose={closeDisabled ? undefined : onClose}
      fullWidth
      maxWidth='xs'
      component={onSubmit ? 'form' : 'div'}
      onSubmit={onSubmit}
      onKeyDown={onKeyDown}
      sx={{
        '& .MuiDialog-container': {
          height: 'var(--visible-height, 100%)',
          ...dialogInsets,
        },
      }}
      slotProps={{
        paper: {
          'aria-label': title,
          sx: { my: 2, maxHeight: 'calc(100% - 16px)' },
        },
      }}
    >
      <WindowHead {...head} />
      <Box sx={{ minHeight: 0, overflowY: 'auto' }}>{children}</Box>
    </Dialog>
  );
};
