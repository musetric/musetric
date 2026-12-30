import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { SheetWindow } from '../../../components/window/SheetWindow.js';
import { useProjectStore } from '../store.js';
import { MixdownContent } from './MixdownContent.js';
import { forgetMixdownFailure } from './mixdownExport.js';

export const MixdownDialog: FC = () => {
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const open = useProjectStore((state) => state.mixdownOpen);
  const setOpen = useProjectStore((state) => state.setMixdownOpen);
  const [dialog, setDialog] = useState<HTMLDivElement | null>();

  return (
    <SheetWindow
      open={open}
      contentWidth={376}
      dialogRef={setDialog}
      title={t('pages.project.mixdown.title')}
      onClose={() => {
        forgetMixdownFailure(projectId);
        setOpen(false);
      }}
    >
      <MixdownContent sideAnchor={dialog ?? undefined} />
    </SheetWindow>
  );
};
