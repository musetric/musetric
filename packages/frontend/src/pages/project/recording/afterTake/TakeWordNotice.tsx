import { Alert, AlertTitle, Box, Button } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../../store.js';
import { useOpenVoiceCalibration } from '../../voiceCalibration/useOpenVoiceCalibration.js';
import { type TakeWord } from './takeWord.js';

type WordTexts = {
  title: string;
  text: string;
};

const useWordTexts = () => {
  const { t, i18n } = useTranslation();
  const describe = (db: number) => {
    const value = new Intl.NumberFormat(i18n.language, {
      maximumFractionDigits: 0,
    }).format(Math.abs(db));
    return db < 0
      ? t('pages.project.take.loudness.quieter', { value })
      : t('pages.project.take.loudness.louder', { value });
  };
  return (word: TakeWord): WordTexts => {
    if (word.kind === 'none') {
      return {
        title: t('pages.project.take.loudness.none.title'),
        text: t('pages.project.take.loudness.none.text'),
      };
    }
    if (word.kind === 'uneven') {
      return {
        title: t('pages.project.take.loudness.uneven.title'),
        text: t('pages.project.take.loudness.uneven.text', {
          least: describe(word.leastDb),
          most: describe(word.mostDb),
        }),
      };
    }
    const value = Math.abs(word.offsetDb).toFixed(0);
    return word.offsetDb < 0
      ? {
          title: t('pages.project.take.loudness.quiet.title', { value }),
          text: t('pages.project.take.loudness.quiet.text'),
        }
      : {
          title: t('pages.project.take.loudness.loud.title', { value }),
          text: t('pages.project.take.loudness.loud.text'),
        };
  };
};

export type TakeWordNoticeProps = {
  projectId: number;
  word: TakeWord;
  onClose: () => void;
};

export const TakeWordNotice: FC<TakeWordNoticeProps> = (props) => {
  const { projectId, word, onClose } = props;
  const { t } = useTranslation();
  const { title, text } = useWordTexts()(word);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const openVoiceCalibration = useOpenVoiceCalibration(projectId);

  return (
    <Alert
      severity={word.kind === 'uneven' ? 'info' : 'warning'}
      closeText={t('pages.project.take.loudness.close')}
      onClose={onClose}
    >
      <AlertTitle>{title}</AlertTitle>
      <Box>{text}</Box>
      <Button
        color='inherit'
        size='small'
        sx={{ mt: 1, ml: -1.25 }}
        onClick={() => {
          onClose();
          if (word.kind === 'none') {
            setAudioSettingsOpen(true);
          } else {
            openVoiceCalibration('take');
          }
        }}
      >
        {word.kind === 'none'
          ? t('pages.project.audioSettings.title')
          : t('pages.project.audioSettings.voiceLevel.open')}
      </Button>
    </Alert>
  );
};
