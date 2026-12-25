import {
  Button,
  DialogActions,
  DialogContent,
  Typography,
} from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { DialogWindow } from '../../../components/window/DialogWindow.js';
import { useProjectStore } from '../store.js';
import { ownVoice } from './ownVoice.js';

export const HeadphonesQuestion: FC = () => {
  const { t } = useTranslation();
  const open = useProjectStore((state) => state.headphonesQuestionOpen);
  const setOpen = useProjectStore((state) => state.setHeadphonesQuestionOpen);

  return (
    <DialogWindow
      open={open}
      title={t('pages.project.mix.headphones.title')}
      onClose={() => setOpen(false)}
    >
      <DialogContent>
        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
          {t('pages.project.mix.headphones.text')}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setOpen(false)}>
          {t('pages.project.mix.headphones.cancel')}
        </Button>
        <Button variant='contained' onClick={ownVoice.confirmHeadphones}>
          {t('pages.project.mix.headphones.confirm')}
        </Button>
      </DialogActions>
    </DialogWindow>
  );
};
