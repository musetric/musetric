import CloseIcon from '@mui/icons-material/Close';
import { Alert, Button, IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { type CalibrationOutputChange, useProjectStore } from '../store.js';

export type CalibrationOutputChangedNoticeProps = {
  change: CalibrationOutputChange;
};

export const CalibrationOutputChangedNotice: FC<
  CalibrationOutputChangedNoticeProps
> = (props) => {
  const { change } = props;
  const { t } = useTranslation();
  const setOutputChange = useProjectStore(
    (state) => state.setCalibrationOutputChange,
  );
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const setPrompt = useProjectStore((state) => state.setCalibrationPrompt);

  return (
    <Alert
      severity='warning'
      action={
        <>
          <Button
            color='inherit'
            size='small'
            onClick={() => {
              setOutputChange(undefined);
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
              setOutputChange(undefined);
            }}
          >
            <CloseIcon fontSize='small' />
          </IconButton>
        </>
      }
    >
      {change === 'outputLagGrew'
        ? t('pages.project.calibration.outputLagGrew.message')
        : t('pages.project.calibration.outputChanged.message')}
    </Alert>
  );
};
