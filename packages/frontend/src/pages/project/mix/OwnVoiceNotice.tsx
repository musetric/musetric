import { Alert } from '@mui/material';
import { fullVoicePercent, monitorLevelOf } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import {
  type UnheardVoice,
  type UnheardVoiceNotice,
} from './useUnheardVoice.js';

const useUnheardText = () => {
  const { t } = useTranslation();
  const fullLevel = useEngineStore((state) =>
    monitorLevelOf(state.voiceLevel.gainDb, fullVoicePercent),
  );
  const toMost = (level: number) =>
    Math.floor((level / fullLevel) * fullVoicePercent);
  return (unheard: UnheardVoice) => {
    if (unheard.kind === 'late') {
      return t('pages.project.mix.unheard.late', {
        value: Math.round(unheard.delayMs),
      });
    }
    if (unheard.kind === 'untimed') {
      return t('pages.project.mix.unheard.untimed');
    }
    if (unheard.kind === 'unknownOutput') {
      return t('pages.project.mix.unheard.unknownOutput');
    }
    if (unheard.kind === 'feedback') {
      const most = toMost(unheard.mostLevel);
      return most < 1
        ? t('pages.project.mix.unheard.feedback.always')
        : t('pages.project.mix.unheard.feedback.above', { most });
    }
    if (unheard.kind === 'noise') {
      const most = toMost(unheard.mostLevel);
      return most < 1
        ? t('pages.project.mix.unheard.noise.always')
        : t('pages.project.mix.unheard.noise.above', { most });
    }
    if (unheard.kind === 'take') {
      return t('pages.project.mix.unheard.take');
    }
    return unheard.kind === 'lost'
      ? t('pages.project.mix.unheard.lost')
      : t('pages.project.mix.unheard.failed');
  };
};

export type OwnVoiceNoticeProps = Pick<UnheardVoiceNotice, 'unheard' | 'close'>;

export const OwnVoiceNotice: FC<OwnVoiceNoticeProps> = (props) => {
  const { unheard, close } = props;
  const describe = useUnheardText();

  return (
    <Alert severity='warning' onClose={close}>
      {describe(unheard)}
    </Alert>
  );
};
