import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { useTakeSong } from '../../takeSong.js';
import { openVoiceCalibration } from '../../voiceCalibration/openVoiceCalibration.js';
import { TakeNotice } from '../TakeNotice.js';
import { type TakeWord } from './takeWord.js';
import { useShiftTexts } from './useShiftTexts.js';

type SaidWord = Exclude<TakeWord, { kind: 'steady' }>;

type WordTexts = {
  title: string;
  text: string;
  action: string;
};

const useWordTexts = () => {
  const describeShift = useShiftTexts();
  const { t, i18n } = useTranslation();
  const describe = (db: number) => {
    const value = new Intl.NumberFormat(i18n.language, {
      maximumFractionDigits: 0,
    }).format(Math.abs(db));
    return db < 0
      ? t('pages.project.take.loudness.quieter', { value })
      : t('pages.project.take.loudness.louder', { value });
  };
  return (word: SaidWord): WordTexts => {
    if (word.kind === 'shift') {
      return describeShift(word);
    }
    if (word.kind === 'none') {
      return {
        title: t('pages.project.take.loudness.none.title'),
        text: t('pages.project.take.loudness.none.text'),
        action: t('pages.project.audioSettings.title'),
      };
    }
    const action = t('pages.project.audioSettings.voiceLevel.open');
    if (word.kind === 'broken') {
      return {
        title: t('pages.project.take.loudness.broken.title'),
        text: t('pages.project.take.loudness.broken.text'),
        action,
      };
    }
    if (word.kind === 'uneven') {
      return {
        title: t('pages.project.take.loudness.uneven.title'),
        text: t('pages.project.take.loudness.uneven.text', {
          least: describe(word.leastDb),
          most: describe(word.mostDb),
        }),
        action,
      };
    }
    const value = Math.abs(word.offsetDb).toFixed(0);
    return word.offsetDb < 0
      ? {
          title: t('pages.project.take.loudness.quiet.title', { value }),
          text: t('pages.project.take.loudness.quiet.text'),
          action,
        }
      : {
          title: t('pages.project.take.loudness.loud.title', { value }),
          text: t('pages.project.take.loudness.loud.text'),
          action,
        };
  };
};

const getSeverity = (word: SaidWord) => {
  if (word.kind === 'broken') {
    return 'error';
  }
  return word.kind === 'uneven' || (word.kind === 'shift' && word.calibrated)
    ? 'info'
    : 'warning';
};

export type TakeWordNoticeProps = {
  projectId: number;
  takeId: string;
  word: SaidWord;
  onClose: () => void;
};

export const TakeWordNotice: FC<TakeWordNoticeProps> = (props) => {
  const { projectId, takeId, word, onClose } = props;
  const texts = useWordTexts()(word);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const song = useTakeSong(projectId);
  const setCalibrationPrompt = useProjectStore(
    (state) => state.setCalibrationPrompt,
  );
  const sungTakeId = useEngineStore((state) => state.sungTake?.takeId);
  const refused = useEngineStore((state) => state.voiceLevel.refused);

  return (
    <TakeNotice
      severity={getSeverity(word)}
      {...texts}
      action={word.kind === 'broken' && refused ? undefined : texts.action}
      onAction={() => {
        onClose();
        if (word.kind === 'none') {
          setAudioSettingsOpen(true);
        } else if (word.kind === 'shift') {
          setCalibrationPrompt(takeId === sungTakeId ? 'take' : 'settings');
        } else {
          openVoiceCalibration('take', song);
        }
      }}
      onClose={onClose}
    />
  );
};
