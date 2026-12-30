import {
  Dialog,
  Drawer,
  Popover,
  type PopoverActions,
  type PopoverProps,
  Stack,
} from '@mui/material';
import {
  type FC,
  type ReactNode,
  type Ref,
  useEffect,
  useRef,
  useState,
} from 'react';
import { useSheetScreen } from './useSheetScreen.js';
import { WindowHead, type WindowHeadProps } from './WindowHead.js';
import {
  dialogSides,
  sheetBottomPadding,
  sheetMaxHeight,
  sheetSides,
  windowEdge,
} from './windowSizes.js';

const sheetWidth = 640;

export type SheetWindowProps = WindowHeadProps & {
  open: boolean;
  contentWidth: number;
  anchorEl?: Element;
  placement?: Required<Pick<PopoverProps, 'anchorOrigin' | 'transformOrigin'>>;
  dialogRef?: Ref<HTMLDivElement>;
  disableGutters?: boolean;
  children: ReactNode;
};

export const SheetWindow: FC<SheetWindowProps> = (props) => {
  const {
    open,
    contentWidth,
    anchorEl,
    placement,
    dialogRef,
    disableGutters = false,
    children,
    ...head
  } = props;
  const { title, onClose } = head;
  const sheet = useSheetScreen(open);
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

  const width = contentWidth + 2 * windowEdge;
  const content = (
    <>
      <WindowHead {...head} />
      <Stack
        sx={{
          minHeight: 0,
          overflowY: 'auto',
          px: disableGutters ? 0 : `${windowEdge}px`,
          pb: sheet ? sheetBottomPadding : `${windowEdge}px`,
        }}
      >
        {children}
      </Stack>
    </>
  );

  if (sheet) {
    return (
      <Drawer
        anchor='bottom'
        open={open}
        onClose={onClose}
        slotProps={{
          paper: {
            role: 'dialog',
            'aria-label': title,
            sx: {
              ...sheetSides,
              maxWidth: sheetWidth,
              mx: 'auto',
              maxHeight: sheetMaxHeight,
            },
          },
        }}
      >
        {content}
      </Drawer>
    );
  }

  if (placement) {
    return (
      <Popover
        action={popoverActionsRef}
        open={open}
        anchorEl={anchorEl}
        onClose={onClose}
        {...placement}
        slotProps={{
          paper: {
            ref: setPopoverPaper,
            role: 'dialog',
            'aria-label': title,
            sx: { display: 'flex', flexDirection: 'column', width },
          },
        }}
      >
        {content}
      </Popover>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      maxWidth={false}
      sx={{ '& .MuiDialog-container': dialogSides }}
      slotProps={{
        paper: {
          ref: dialogRef,
          'aria-label': title,
          sx: {
            m: 2,
            width,
            maxWidth: 'calc(100% - 16px)',
            maxHeight: 'calc(100% - 16px)',
            borderRadius: 3,
          },
        },
      }}
    >
      {content}
    </Dialog>
  );
};
