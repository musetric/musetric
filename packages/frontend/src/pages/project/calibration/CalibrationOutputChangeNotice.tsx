import CloseIcon from '@mui/icons-material/Close';
import { Alert, Button, IconButton } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { type CalibrationOutputChange, useProjectStore } from '../store.js';

export type CalibrationOutputChangeNoticeProps = {
  change: CalibrationOutputChange;
};

export const CalibrationOutputChangeNotice: FC<
  CalibrationOutputChangeNoticeProps
> = (props) => {
  const { change } = props;
  const { t } = useTranslation();
  const setOutputChange = useProjectStore(
    (state) => state.setCalibrationOutputChange,
  );
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const setCalibrationPrompt = useProjectStore(
    (state) => state.setCalibrationPrompt,
  );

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
              void engine.microphoneAccess.use().then((allowed) => {
                if (allowed) {
                  setAudioSettingsOpen(false);
                  setCalibrationPrompt('settings');
                }
              });
            }}
          >
            {t('pages.project.calibration.calibrate')}
          </Button>
          <IconButton
            size='small'
            color='inherit'
            aria-label={t('pages.project.calibration.outputChange.close')}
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
