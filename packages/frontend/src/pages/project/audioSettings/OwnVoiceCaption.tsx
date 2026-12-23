import { Link, Typography } from '@mui/material';
import { type MonitoringState } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { ownVoice } from '../mix/ownVoice.js';

const noticedDelayMs = 30;

const useCaption = (monitoring: MonitoringState) => {
  const { t } = useTranslation();
  if (monitoring.status === 'heard' && monitoring.delayMs > noticedDelayMs) {
    return t('pages.project.mix.littleLate', {
      value: Math.round(monitoring.delayMs),
    });
  }
  if (monitoring.status !== 'refused') {
    return undefined;
  }
  const { refusal } = monitoring;
  if (refusal.kind === 'late') {
    return t('pages.project.mix.unheard.late', {
      value: Math.round(refusal.delayMs),
    });
  }
  if (refusal.kind === 'untimed') {
    return t('pages.project.mix.unheard.untimed');
  }
  return refusal.kind === 'unknownOutput'
    ? t('pages.project.mix.unheard.unknownOutput')
    : undefined;
};

export const OwnVoiceCaption: FC = () => {
  const { t } = useTranslation();
  const monitoring = useEngineStore((state) => state.monitoring);
  const caption = useCaption(monitoring);

  if (!caption) {
    return undefined;
  }
  return (
    <Typography
      variant='caption'
      component='div'
      sx={{ mt: -2, color: 'text.secondary' }}
    >
      {caption}{' '}
      {monitoring.status === 'refused' && (
        <Link
          component='button'
          variant='caption'
          underline='none'
          sx={{ verticalAlign: 'baseline' }}
          onClick={() => {
            void ownVoice.open();
          }}
        >
          {t('pages.project.mix.tryAgain')}
        </Link>
      )}
    </Typography>
  );
};
