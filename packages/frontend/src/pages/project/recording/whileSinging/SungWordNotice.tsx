import CloseIcon from '@mui/icons-material/Close';
import { Alert, Button, IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { type SungWord } from './sungWord.js';

export type SungWordNoticeProps = {
  word: SungWord;
  onCalibrate?: () => void;
  onClose: () => void;
};

export const SungWordNotice: FC<SungWordNoticeProps> = (props) => {
  const { word, onCalibrate, onClose } = props;
  const { t } = useTranslation();
  const describe = () => {
    if (word.kind === 'broken') {
      return t('pages.project.take.singing.broken');
    }
    const value = Math.abs(word.offsetDb).toFixed(0);
    return word.offsetDb < 0
      ? t('pages.project.take.singing.quiet', { value })
      : t('pages.project.take.singing.loud', { value });
  };

  return (
    <Alert
      severity={word.kind === 'broken' ? 'error' : 'warning'}
      sx={{
        px: 1.5,
        '& .MuiAlert-icon': { mr: 1.5 },
        '& .MuiAlert-action': { pl: 0.5, mr: 0 },
      }}
      action={
        <>
          {onCalibrate && (
            <Button
              color='inherit'
              size='small'
              sx={{ px: 0.5, whiteSpace: 'nowrap' }}
              onClick={onCalibrate}
            >
              {t('pages.project.take.singing.calibrate')}
            </Button>
          )}
          <IconButton
            size='small'
            color='inherit'
            aria-label={t('pages.project.take.close')}
            onClick={onClose}
          >
            <CloseIcon fontSize='small' />
          </IconButton>
        </>
      }
    >
      {describe()}
    </Alert>
  );
};
