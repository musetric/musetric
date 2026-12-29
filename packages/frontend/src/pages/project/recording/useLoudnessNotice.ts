import VolumeDownIcon from '@mui/icons-material/VolumeDown';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../app/notices/notice.js';
import { type LoudnessWord } from './afterTake/takeWord.js';

export type LoudnessActions = {
  waiting?: boolean;
  onFix: () => void;
  onCalibrate?: () => void;
};

export const useLoudnessNotice = () => {
  const { t, i18n } = useTranslation();
  return (
    word: LoudnessWord,
    actions: LoudnessActions,
  ): Omit<Notice, 'id' | 'onClose'> => {
    const { waiting, onFix, onCalibrate } = actions;
    const digits = word.kind === 'far' ? 0 : 1;
    const value = new Intl.NumberFormat(i18n.language, {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(Math.abs(word.offsetDb));
    const quiet = word.offsetDb < 0;
    return {
      kind: 'advice',
      Icon: quiet ? VolumeDownIcon : VolumeUpIcon,
      title: quiet
        ? t('pages.project.take.loudness.quiet', { value })
        : t('pages.project.take.loudness.loud', { value }),
      text: t('pages.project.take.loudness.text'),
      main: {
        name: t('pages.project.take.loudness.fix'),
        short: t('pages.project.take.loudness.fixShort'),
        disabled: waiting,
        keepsNotice: true,
        press: onFix,
      },
      second: onCalibrate && {
        name: t('pages.project.audioSettings.voiceLevel.open'),
        disabled: waiting,
        keepsNotice: true,
        press: onCalibrate,
      },
    };
  };
};
