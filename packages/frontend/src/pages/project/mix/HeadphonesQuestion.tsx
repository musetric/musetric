import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../store.js';
import { ownVoice } from './ownVoice.js';

export const HeadphonesQuestion: FC = () => {
  const { t } = useTranslation();
  const open = useProjectStore((state) => state.headphonesQuestionOpen);
  const setOpen = useProjectStore((state) => state.setHeadphonesQuestionOpen);

  return (
    <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth='xs'>
      <DialogTitle>{t('pages.project.mix.headphones.title')}</DialogTitle>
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
    </Dialog>
  );
};
