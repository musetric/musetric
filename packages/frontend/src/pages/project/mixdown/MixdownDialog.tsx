import { useMediaQuery } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SheetDialog } from '../../../components/window/SheetDialog.js';
import { useProjectStore } from '../store.js';
import { MixdownContent } from './MixdownContent.js';

export const MixdownDialog: FC = () => {
  const { t } = useTranslation();
  const isDesktop = useMediaQuery((theme) => theme.breakpoints.up('sm'));
  const open = useProjectStore((state) => state.mixdownOpen);
  const setOpen = useProjectStore((state) => state.setMixdownOpen);
  const [paper, setPaper] = useState<HTMLDivElement | null>();

  return (
    <SheetDialog
      open={open}
      width={400}
      paperRef={setPaper}
      title={t('pages.project.mixdown.title')}
      onClose={() => {
        setOpen(false);
      }}
    >
      <MixdownContent sideAnchor={(isDesktop && paper) || undefined} />
    </SheetDialog>
  );
};
