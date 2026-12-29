import GraphicEqIcon from '@mui/icons-material/GraphicEq';
import MicIcon from '@mui/icons-material/Mic';
import ScheduleIcon from '@mui/icons-material/Schedule';
import VoiceOverOffIcon from '@mui/icons-material/VoiceOverOff';
import { useTranslation } from 'react-i18next';
import { type Notice } from '../../../../app/notices/notice.js';
import { noticeTints } from '../../../../app/theme/noticeLook.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';
import { useProjectStore } from '../../store.js';
import { type TakeSong } from '../../takeSong.js';
import { openVoiceCalibration } from '../../voiceCalibration/openVoiceCalibration.js';
import { type LoudnessWord, type TakeWord } from './takeWord.js';
import { useShiftTexts } from './useShiftTexts.js';

type SaidWord = Exclude<TakeWord, LoudnessWord>;

type NoticeWords = Omit<Notice, 'id' | 'onClose'>;

export const useTakeWordNotice = (song: TakeSong) => {
  const { t, i18n } = useTranslation();
  const describeShift = useShiftTexts();
  const sungTakeId = useEngineStore((state) => state.sungTake?.takeId);
  const refused = useEngineStore((state) => state.voiceLevel.refused);

  const describe = (db: number) => {
    const value = new Intl.NumberFormat(i18n.language, {
      maximumFractionDigits: 0,
    }).format(Math.abs(db));
    return db < 0
      ? t('pages.project.take.loudness.quieter', { value })
      : t('pages.project.take.loudness.louder', { value });
  };
  const calibrate = {
    name: t('pages.project.audioSettings.voiceLevel.open'),
    short: t('pages.project.audioSettings.voiceLevel.open'),
    press: () => {
      openVoiceCalibration('take', song);
    },
  };

  return (word: SaidWord, takeId: string): NoticeWords => {
    if (word.kind === 'shift') {
      const { action, short, ...texts } = describeShift(word);
      return {
        ...texts,
        kind: 'advice',
        Icon: ScheduleIcon,
        main: {
          name: action,
          short,
          press: () => {
            useProjectStore
              .getState()
              .setCalibrationPrompt(
                takeId === sungTakeId ? 'take' : 'settings',
              );
          },
        },
      };
    }
    if (word.kind === 'none') {
      return {
        kind: 'advice',
        Icon: VoiceOverOffIcon,
        title: t('pages.project.take.loudness.none.title'),
        line: t('pages.project.take.loudness.none.line'),
        text: t('pages.project.take.loudness.none.text'),
        main: {
          name: t('pages.project.audioSettings.title'),
          short: t('pages.project.take.loudness.none.settings'),
          press: () => {
            useProjectStore.getState().setAudioSettingsOpen(true);
          },
        },
      };
    }
    if (word.kind === 'broken') {
      return {
        kind: 'advice',
        tint: noticeTints.red,
        Icon: MicIcon,
        title: t('pages.project.take.loudness.broken.title'),
        line: t('pages.project.take.loudness.broken.line'),
        text: t('pages.project.take.loudness.broken.text'),
        main: refused ? undefined : calibrate,
      };
    }
    return {
      kind: 'advice',
      Icon: GraphicEqIcon,
      title: t('pages.project.take.loudness.uneven.title'),
      line: t('pages.project.take.loudness.uneven.line'),
      text: t('pages.project.take.loudness.uneven.text', {
        least: describe(word.leastDb),
        most: describe(word.mostDb),
      }),
      main: calibrate,
    };
  };
};
