import { Button, Stack, Typography } from '@mui/material';
import { isTauri } from '@tauri-apps/api/core';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { saveLog } from '../log/saveLog.js';
import { type BootFailure } from './bootFailure.js';
import { safeAreaPadding } from './theme/safeArea.js';

const useHint = (failure: BootFailure): string => {
  const { t } = useTranslation();
  if (failure === 'unknown') {
    return isTauri()
      ? t('app.bootFailure.unknown.app')
      : t('app.bootFailure.unknown.browser');
  }
  if (isTauri()) {
    return t('app.bootFailure.noWebGpu.app');
  }
  return window.isSecureContext
    ? t('app.bootFailure.noWebGpu.browser')
    : t('app.bootFailure.noWebGpu.insecurePage');
};

export type BootFailurePageProps = {
  failure: BootFailure;
};

export const BootFailurePage: FC<BootFailurePageProps> = (props) => {
  const { failure } = props;
  const { t } = useTranslation();
  const hint = useHint(failure);

  return (
    <Stack
      sx={[
        {
          gap: 2,
          height: '100dvh',
          justifyContent: 'center',
          alignItems: 'center',
          textAlign: 'center',
        },
        (theme) => safeAreaPadding(theme, 4),
      ]}
    >
      <Typography variant='h6' component='h1'>
        {failure === 'noWebGpu'
          ? t('app.bootFailure.noWebGpu.title')
          : t('app.bootFailure.unknown.title')}
      </Typography>
      <Typography sx={{ color: 'text.secondary' }}>{hint}</Typography>
      <Button onClick={saveLog}>{t('app.bootFailure.saveLog')}</Button>
    </Stack>
  );
};
