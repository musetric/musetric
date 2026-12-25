import { Alert, Box, Snackbar } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import {
  forgetProcessingFailure,
  useProcessingFailure,
} from '../../api/processingFailure.js';

export const ProcessingFailedAlert: FC = () => {
  const { t } = useTranslation();
  const change = useProcessingFailure((state) => state.change);
  if (!change) {
    return undefined;
  }

  const words = {
    pause: t('pages.processing.pauseFailed'),
    resume: t('pages.processing.resumeFailed'),
    retry: t('pages.processing.retryFailed'),
    order: t('pages.processing.orderFailed'),
  };
  return (
    <Alert severity='error' onClose={forgetProcessingFailure}>
      {words[change]}
    </Alert>
  );
};

export const ProcessingFailedNotice: FC = () => (
  <Snackbar open>
    <Box>
      <ProcessingFailedAlert />
    </Box>
  </Snackbar>
);
