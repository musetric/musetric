import { Button, Stack, Typography } from '@mui/material';
import { type MicrophoneAccess } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';

export type MicrophoneAccessRowProps = {
  access: Exclude<MicrophoneAccess, { status: 'allowed' }>;
};

const useAccessText = (props: MicrophoneAccessRowProps) => {
  const { t } = useTranslation();
  const { access } = props;
  if (access.status === 'unasked') {
    return t('pages.project.audioSettings.access.unasked');
  }
  if (access.blocker === 'app') {
    return t('pages.project.audioSettings.access.blocked.app');
  }
  if (access.blocker === 'system') {
    return t('pages.project.audioSettings.access.blocked.system');
  }
  return t('pages.project.audioSettings.access.blocked.site');
};

export const MicrophoneAccessRow: FC<MicrophoneAccessRowProps> = (props) => {
  const { t } = useTranslation();
  const text = useAccessText(props);

  return (
    <Stack
      direction='row'
      sx={{ gap: 2, alignItems: 'center', justifyContent: 'space-between' }}
    >
      <Stack sx={{ gap: 0.5 }}>
        <Typography variant='body1'>
          {t('pages.project.audioSettings.input')}
        </Typography>
        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
          {text}
        </Typography>
      </Stack>
      <Button
        variant='outlined'
        sx={{ flexShrink: 0 }}
        onClick={() => {
          void engine.microphoneAccess.use();
        }}
      >
        {props.access.status === 'unasked'
          ? t('pages.project.audioSettings.access.allow')
          : t('pages.project.audioSettings.access.howTo')}
      </Button>
    </Stack>
  );
};
