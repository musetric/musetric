import { Box, Dialog, Drawer, useMediaQuery } from '@mui/material';
import { type FC, type PropsWithChildren } from 'react';

export type CalibrationWindowProps = PropsWithChildren<{
  open: boolean;
  onClose?: () => void;
}>;

export const CalibrationWindow: FC<CalibrationWindowProps> = (props) => {
  const { open, onClose, children } = props;
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('sm'));

  if (isDesktop) {
    return (
      <Dialog
        open={open}
        onClose={onClose}
        maxWidth={false}
        slotProps={{
          paper: {
            sx: {
              width: 880,
              maxWidth: 'calc(100% - 16px)',
              maxHeight: 'calc(100% - 16px)',
              m: 2,
              borderRadius: 3,
            },
          },
        }}
      >
        {children}
      </Dialog>
    );
  }

  return (
    <Drawer anchor='bottom' open={open} onClose={onClose}>
      <Box
        sx={{
          width: '100%',
          maxWidth: 460,
          mx: 'auto',
          pb: 'env(safe-area-inset-bottom)',
        }}
      >
        {children}
      </Box>
    </Drawer>
  );
};
