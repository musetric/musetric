import { Box, Dialog } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC, type PropsWithChildren, type Ref } from 'react';

const rise = keyframes`
  from {
    transform: translateY(100%);
  }
`;

export type SheetDialogProps = PropsWithChildren<{
  open: boolean;
  width: number;
  paperRef?: Ref<HTMLDivElement>;
  onClose?: () => void;
}>;

export const SheetDialog: FC<SheetDialogProps> = (props) => {
  const { open, width, paperRef, onClose, children } = props;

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
          ref: paperRef,
          sx: (theme) => ({
            m: { xs: 0, sm: 2 },
            width: { xs: '100%', sm: width },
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
        }}
      >
        {children}
      </Box>
    </Dialog>
  );
};
