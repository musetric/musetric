import { Box, Dialog } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC, type PropsWithChildren } from 'react';

const rise = keyframes`
  from {
    transform: translateY(100%);
  }
`;

export type CalibrationWindowProps = PropsWithChildren<{
  open: boolean;
  onClose?: () => void;
}>;

export const CalibrationWindow: FC<CalibrationWindowProps> = (props) => {
  const { open, onClose, children } = props;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      scroll='paper'
      maxWidth={false}
      sx={{
        '& .MuiDialog-container': {
          alignItems: { xs: 'flex-end', sm: 'center' },
        },
      }}
      slotProps={{
        paper: {
          sx: (theme) => ({
            m: { xs: 0, sm: 2 },
            width: { xs: '100%', sm: 880 },
            maxWidth: { xs: '100%', sm: 'calc(100% - 16px)' },
            maxHeight: { xs: '100%', sm: 'calc(100% - 16px)' },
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
      <Box
        sx={{
          width: '100%',
          maxWidth: { xs: 460, sm: 'none' },
          mx: 'auto',
          pb: { xs: 'env(safe-area-inset-bottom)', sm: 0 },
        }}
      >
        {children}
      </Box>
    </Dialog>
  );
};
