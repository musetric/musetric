import { Box, useMediaQuery } from '@mui/material';
import { type FC, useState } from 'react';
import { lowScreen } from '../../../components/lowScreen.js';
import { SheetDialog } from '../../../components/SheetDialog.js';
import { useProjectStore } from '../store.js';
import { MixdownContent } from './MixdownContent.js';

export const MixdownDialog: FC = () => {
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('sm'));
  const open = useProjectStore((state) => state.mixdownOpen);
  const setOpen = useProjectStore((state) => state.setMixdownOpen);
  const [paper, setPaper] = useState<HTMLDivElement | null>();

  return (
    <SheetDialog
      open={open}
      width={400}
      paperRef={setPaper}
      onClose={() => {
        setOpen(false);
      }}
    >
      <Box
        sx={{
          p: { xs: 4, sm: 6 },
          pb: { xs: 'max(18px, env(safe-area-inset-bottom))', sm: 6 },
          [lowScreen]: { py: 2.5 },
        }}
      >
        <MixdownContent sideAnchor={(isDesktop && paper) || undefined} />
      </Box>
    </SheetDialog>
  );
};
