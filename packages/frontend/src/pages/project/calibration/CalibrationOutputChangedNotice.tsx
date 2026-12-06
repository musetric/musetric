import CloseIcon from '@mui/icons-material/Close';
import { Alert, Button, IconButton, Snackbar } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../store.js';

export const CalibrationOutputChangedNotice: FC = () => {
  const { t } = useTranslation();
  const setOutputChanged = useProjectStore(
    (state) => state.setCalibrationOutputChanged,
  );
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const setPrompt = useProjectStore((state) => state.setCalibrationPrompt);

  return (
    <Snackbar open anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
      <Alert
        severity='warning'
        action={
          <>
            <Button
              color='inherit'
              size='small'
              onClick={() => {
                setOutputChanged(false);
                setAudioSettingsOpen(false);
                setPrompt('settings');
              }}
            >
              {t('pages.project.calibration.calibrate')}
            </Button>
            <IconButton
              size='small'
              color='inherit'
              aria-label={t('pages.project.calibration.outputChanged.close')}
              onClick={() => {
                setOutputChanged(false);
              }}
            >
              <CloseIcon fontSize='small' />
            </IconButton>
          </>
        }
      >
        {t('pages.project.calibration.outputChanged.message')}
      </Alert>
    </Snackbar>
  );
};
