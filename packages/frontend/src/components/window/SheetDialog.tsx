import { Box, Dialog } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC, type ReactNode, type Ref } from 'react';
import { WindowHead, type WindowHeadProps } from './WindowHead.js';
import {
  dialogSides,
  sheetBottomPadding,
  sheetMaxHeight,
  windowHeight,
} from './windowSizes.js';

const rise = keyframes`
  from {
    transform: translateY(100%);
  }
`;

export type SheetDialogProps = WindowHeadProps & {
  open: boolean;
  width: number;
  paperRef?: Ref<HTMLDivElement>;
  children: ReactNode;
};

export const SheetDialog: FC<SheetDialogProps> = (props) => {
  const { open, width, paperRef, children, ...head } = props;
  const { title, closeDisabled, onClose } = head;

  return (
    <Dialog
      open={open}
      onClose={closeDisabled ? undefined : onClose}
      maxWidth={false}
      sx={{
        '& .MuiDialog-container': {
          alignItems: { xs: 'flex-end', sm: 'center' },
          ...dialogSides,
        },
      }}
      slotProps={{
        paper: {
          ref: paperRef,
          'aria-label': title,
          sx: (theme) => ({
            m: { xs: 0, sm: 2 },
            width: { xs: '100%', sm: width },
            maxWidth: { xs: '100%', sm: 'calc(100% - 16px)' },
            maxHeight: { xs: sheetMaxHeight, sm: 'calc(100% - 16px)' },
            borderRadius: { xs: 0, sm: 3 },
            [theme.breakpoints.down('sm')]: {
              animation: `${rise} ${theme.transitions.duration.enteringScreen}ms ${theme.transitions.easing.easeOut}`,
              transform: open ? undefined : 'translateY(100%)',
              transition: theme.transitions.create('transform', {
                duration: theme.transitions.duration.leavingScreen,
              }),
            },
          }),
        },
      }}
    >
      <WindowHead {...head} />
      <Box
        sx={{
          minHeight: 0,
          overflowY: 'auto',
          px: 4,
          pt: `${windowHeight.above}px`,
          pb: { xs: sheetBottomPadding, sm: `${windowHeight.below}px` },
        }}
      >
        {children}
      </Box>
    </Dialog>
  );
};
