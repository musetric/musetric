import { Link, Typography } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { ownVoice } from '../mix/ownVoice.js';
import { useProjectStore } from '../store.js';
import {
  getOwnVoiceAdvice,
  isAboutMicrophone,
  type OwnVoiceAdvice,
} from './ownVoiceAdvice.js';

const useCaption = (advice: OwnVoiceAdvice) => {
  const { t } = useTranslation();
  if (advice.kind === 'late') {
    return t('pages.project.mix.unheard.late', {
      value: Math.round(advice.delayMs),
    });
  }
  if (advice.kind === 'littleLate') {
    return t('pages.project.mix.littleLate', {
      value: Math.round(advice.delayMs),
    });
  }
  if (advice.kind === 'untimed') {
    return t('pages.project.mix.unheard.untimed');
  }
  if (advice.kind === 'unknownOutput') {
    return t('pages.project.mix.unheard.unknownOutput');
  }
  if (advice.kind === 'app') {
    return t('pages.project.audioSettings.ownVoice.app');
  }
  if (advice.kind === 'wired') {
    return t('pages.project.audioSettings.ownVoice.wired');
  }
  if (advice.kind === 'wiredAndOwn') {
    return t('pages.project.audioSettings.ownVoice.wiredAndOwn');
  }
  if (advice.kind === 'own') {
    return t('pages.project.audioSettings.ownVoice.own');
  }
  return t('pages.project.audioSettings.ownVoice.ready');
};

const useAction = (advice: OwnVoiceAdvice) => {
  const { t } = useTranslation();
  const setOpen = useProjectStore((state) => state.setAudioSettingsOpen);
  if (advice.kind === 'ready') {
    return {
      label: t('pages.project.audioSettings.ownVoice.openMix'),
      onClick: () => {
        setOpen(false);
        ownVoice.openMix();
      },
    };
  }
  if (
    advice.kind === 'late' ||
    advice.kind === 'untimed' ||
    advice.kind === 'unknownOutput'
  ) {
    return {
      label: t('pages.project.mix.tryAgain'),
      onClick: () => {
        void ownVoice.open();
      },
    };
  }
  return undefined;
};

export type OwnVoiceCaptionProps = {
  under: 'output' | 'microphone';
};

export const OwnVoiceCaption: FC<OwnVoiceCaptionProps> = (props) => {
  const { under } = props;
  const advice = useEngineStore(useShallow(getOwnVoiceAdvice));
  const caption = useCaption(advice);
  const action = useAction(advice);

  if (isAboutMicrophone(advice) !== (under === 'microphone')) {
    return undefined;
  }
  return (
    <Typography
      variant='caption'
      component='div'
      sx={{ mt: -2, color: 'text.secondary' }}
    >
      {caption}{' '}
      {action && (
        <Link
          component='button'
          variant='caption'
          underline='none'
          sx={{ verticalAlign: 'baseline' }}
          onClick={action.onClick}
        >
          {action.label}
        </Link>
      )}
    </Typography>
  );
};
