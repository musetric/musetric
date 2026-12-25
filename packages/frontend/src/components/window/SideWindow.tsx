import { Drawer, Stack, useMediaQuery } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { WindowHead, type WindowHeadProps } from './WindowHead.js';
import {
  sheetBottomPadding,
  sheetMaxHeight,
  sheetSides,
} from './windowSizes.js';

export type SideWindowProps = WindowHeadProps & {
  open: boolean;
  contentWidth: number;
  sheetHeight?: string;
  children: ReactNode;
};

export const SideWindow: FC<SideWindowProps> = (props) => {
  const { open, contentWidth, sheetHeight, children, ...head } = props;
  const { title, onClose } = head;
  const side = useMediaQuery((theme) => theme.breakpoints.up('sm'));

  return (
    <Drawer
      anchor={side ? 'right' : 'bottom'}
      open={open}
      onClose={onClose}
      slotProps={{
        paper: {
          role: 'dialog',
          'aria-label': title,
          sx: (theme) =>
            side
              ? {
                  width: `calc(${contentWidth}px + ${theme.spacing(8)} + ${sheetSides.right})`,
                  pt: 'env(safe-area-inset-top)',
                  pr: sheetSides.right,
                }
              : {
                  ...sheetSides,
                  maxHeight: sheetHeight
                    ? `min(${sheetHeight}, ${sheetMaxHeight})`
                    : sheetMaxHeight,
                },
        },
      }}
    >
      <WindowHead {...head} />
      <Stack
        sx={{
          gap: 4,
          minHeight: 0,
          overflowY: 'auto',
          scrollPaddingBottom: '8px',
          px: 4,
          pt: 3,
          pb: sheetBottomPadding,
        }}
      >
        {children}
      </Stack>
    </Drawer>
  );
};
