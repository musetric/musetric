import { Box, Dialog } from '@mui/material';
import {
  type FC,
  type KeyboardEventHandler,
  type ReactNode,
  type SubmitEventHandler,
} from 'react';
import { WindowHead, type WindowHeadProps } from './WindowHead.js';
import { dialogInsets, windowHeight } from './windowSizes.js';

const roomForActions = '@container (min-height: 260px)';
const noRoomForActions = '@container (height < 260px)';
const actionsHeight = 64;

const submitInHead = {
  '& .MuiDialogActions-root': {
    position: 'absolute',
    top: windowHeight.above,
    right: windowHeight.head + windowHeight.above,
    height: windowHeight.head - windowHeight.above,
    p: 0,
    '& > :not([type=submit])': { display: 'none' },
  },
};

export type DialogWindowProps = WindowHeadProps & {
  open: boolean;
  onSubmit?: SubmitEventHandler;
  onKeyDown?: KeyboardEventHandler;
  children: ReactNode;
};

export const DialogWindow: FC<DialogWindowProps> = (props) => {
  const { open, onSubmit, onKeyDown, children, ...head } = props;
  const { title, onClose } = head;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth='xs'
      component={onSubmit ? 'form' : 'div'}
      onSubmit={onSubmit}
      onKeyDown={onKeyDown}
      sx={{
        '& .MuiDialog-container': {
          height: 'var(--visible-height, 100%)',
          containerType: 'size',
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
      <Box
        sx={{
          minHeight: 0,
          overflowY: 'auto',
          [roomForActions]: {
            scrollPaddingBottom: actionsHeight,
            '& .MuiDialogActions-root': {
              position: 'sticky',
              bottom: 0,
              zIndex: 1,
              bgcolor: 'background.paper',
              backgroundImage: 'var(--Paper-overlay)',
            },
          },
          [noRoomForActions]: onSubmit && submitInHead,
        }}
      >
        {children}
      </Box>
    </Dialog>
  );
};
