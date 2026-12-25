import {
  Drawer,
  Popover,
  type PopoverActions,
  type PopoverProps,
  Stack,
} from '@mui/material';
import { type FC, type ReactNode, useEffect, useRef, useState } from 'react';
import { useSheetScreen } from './useSheetScreen.js';
import { WindowHead, type WindowHeadProps } from './WindowHead.js';

const sheetWidth = 640;

const bodySx = { minHeight: 0, overflowY: 'auto', px: 4, pt: 1 } as const;

export type PickerWindowProps = WindowHeadProps & {
  anchorEl: HTMLElement | undefined;
  placement: Required<Pick<PopoverProps, 'anchorOrigin' | 'transformOrigin'>>;
  contentWidth: number;
  children: ReactNode;
};

export const PickerWindow: FC<PickerWindowProps> = (props) => {
  const { anchorEl, placement, contentWidth, children, ...head } = props;
  const { title, onClose } = head;
  const sheet = useSheetScreen();
  const popoverActionsRef = useRef<PopoverActions>(null);
  const [popoverPaper, setPopoverPaper] = useState<HTMLDivElement | null>();

  useEffect(() => {
    if (!popoverPaper) return undefined;
    const observer = new ResizeObserver(() => {
      popoverActionsRef.current?.updatePosition();
    });
    observer.observe(popoverPaper);
    return () => {
      observer.disconnect();
    };
  }, [popoverPaper]);

  if (sheet) {
    return (
      <Drawer
        anchor='bottom'
        open={anchorEl !== undefined}
        onClose={onClose}
        slotProps={{
          paper: {
            role: 'dialog',
            'aria-label': title,
            sx: {
              maxWidth: sheetWidth,
              mx: 'auto',
              maxHeight:
                'calc(var(--visible-height, 100dvh) - env(safe-area-inset-top) - 8px)',
            },
          },
        }}
      >
        <WindowHead {...head} />
        <Stack
          sx={{
            ...bodySx,
            pb: 'max(18px, calc(env(safe-area-inset-bottom) - (100lvh - var(--visible-height, 100lvh))))',
          }}
        >
          {children}
        </Stack>
      </Drawer>
    );
  }

  return (
    <Popover
      action={popoverActionsRef}
      open={anchorEl !== undefined}
      anchorEl={anchorEl}
      onClose={onClose}
      {...placement}
      slotProps={{
        paper: {
          ref: setPopoverPaper,
          role: 'dialog',
          'aria-label': title,
          sx: (theme) => ({
            display: 'flex',
            flexDirection: 'column',
            width: `calc(${contentWidth}px + ${theme.spacing(8)})`,
          }),
        },
      }}
    >
      <WindowHead {...head} />
      <Stack sx={{ ...bodySx, pb: 4 }}>{children}</Stack>
    </Popover>
  );
};
