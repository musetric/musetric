import { Alert, AlertTitle, Box, Button } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { type LoudnessWord } from './afterTake/takeWord.js';

export type LoudnessNoticeProps = {
  word: LoudnessWord;
  waiting?: boolean;
  onFix: () => void;
  onCalibrate?: () => void;
  onClose: () => void;
};

export const LoudnessNotice: FC<LoudnessNoticeProps> = (props) => {
  const { word, waiting, onFix, onCalibrate, onClose } = props;
  const { t, i18n } = useTranslation();
  const isFar = word.kind === 'far';
  const digits = isFar ? 0 : 1;
  const value = new Intl.NumberFormat(i18n.language, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(Math.abs(word.offsetDb));

  return (
    <Alert
      severity={isFar ? 'warning' : 'info'}
      closeText={t('pages.project.take.close')}
      onClose={onClose}
    >
      <AlertTitle>
        {word.offsetDb < 0
          ? t('pages.project.take.loudness.quiet.title', { value })
          : t('pages.project.take.loudness.loud.title', { value })}
      </AlertTitle>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button
          variant='contained'
          size='small'
          disabled={waiting}
          onClick={onFix}
        >
          {t('pages.project.take.loudness.fix')}
        </Button>
        {onCalibrate && (
          <Button size='small' disabled={waiting} onClick={onCalibrate}>
            {t('pages.project.audioSettings.voiceLevel.open')}
          </Button>
        )}
      </Box>
    </Alert>
  );
};
