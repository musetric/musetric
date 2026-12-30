import VoiceOverOffIcon from '@mui/icons-material/VoiceOverOff';
import { fullVoicePercent, monitorLevelOf } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { type Notice, type NoticeButton } from '../../../app/notices/notice.js';
import { noticeTints } from '../../../app/theme/noticeLook.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { ownVoice } from './ownVoice.js';
import { type UnheardVoice, useUnheardVoice } from './useUnheardVoice.js';

type UnheardWords = {
  text: string;
  main?: NoticeButton;
};

const useUnheardWords = () => {
  const { t } = useTranslation();
  const fullLevel = useEngineStore((state) =>
    monitorLevelOf(state.voiceLevel.gainDb, fullVoicePercent),
  );
  const openMix: NoticeButton = {
    name: t('pages.project.mix.unheard.openMix'),
    short: t('pages.project.mix.unheard.mix'),
    keepsNotice: true,
    press: ownVoice.openMix,
  };
  const tryAgain: NoticeButton = {
    name: t('app.notices.tryAgain'),
    short: t('app.notices.again'),
    keepsNotice: true,
    press: () => {
      void ownVoice.open();
    },
  };

  return (unheard: UnheardVoice): UnheardWords => {
    if (unheard.kind === 'late') {
      const value = Math.round(unheard.delayMs);
      return {
        text: t('pages.project.mix.unheard.late', { value }),
        main: tryAgain,
      };
    }
    if (unheard.kind === 'untimed') {
      return { text: t('pages.project.mix.unheard.untimed') };
    }
    if (unheard.kind === 'unknownOutput') {
      return { text: t('pages.project.mix.unheard.unknownOutput') };
    }
    if (unheard.kind === 'feedback' || unheard.kind === 'noise') {
      const most = Math.floor(
        (unheard.mostLevel / fullLevel) * fullVoicePercent,
      );
      const howls = unheard.kind === 'feedback';
      if (most < 1) {
        return {
          text: howls
            ? t('pages.project.mix.unheard.feedback.always')
            : t('pages.project.mix.unheard.noise.always'),
        };
      }
      return {
        text: howls
          ? t('pages.project.mix.unheard.feedback.above', { most })
          : t('pages.project.mix.unheard.noise.above', { most }),
        main: openMix,
      };
    }
    if (unheard.kind === 'take') {
      return { text: t('pages.project.mix.unheard.take') };
    }
    return {
      text:
        unheard.kind === 'lost'
          ? t('pages.project.mix.unheard.lost')
          : t('pages.project.mix.unheard.failed'),
      main: tryAgain,
    };
  };
};

export const useOwnVoiceNotice = (): Notice | undefined => {
  const { t } = useTranslation();
  const describe = useUnheardWords();
  const told = useUnheardVoice();
  if (!told) {
    return undefined;
  }
  const { unheard, failure, close } = told;
  const words = describe(unheard);
  return {
    ...words,
    id: `unheard-${unheard.kind}`,
    kind: 'now',
    tint: noticeTints.amber,
    closable: true,
    behindWindows: !failure,
    Icon: VoiceOverOffIcon,
    title: t('pages.project.mix.unheard.title'),
    line: words.main && t('pages.project.mix.unheard.line'),
    onClose: close,
  };
};
