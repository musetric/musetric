import { Typography } from '@mui/material';
import { type FC, useSyncExternalStore } from 'react';
import { useCalibrationStep } from '../calibration/useCalibrationOrder.js';
import { useMicrophoneName } from './useMicrophoneName.js';
import { type VoiceCalibration } from './voiceCalibration.js';

const subscribeNothing = () => () => undefined;

export type MicrophoneCaptionProps = {
  calibration?: VoiceCalibration;
};

export const MicrophoneCaption: FC<MicrophoneCaptionProps> = (props) => {
  const { calibration } = props;
  const { store } = calibration ?? {};
  const step = useCalibrationStep('voice');
  const [microphone] = useMicrophoneName().split(' (');
  const silent = useSyncExternalStore(
    store?.subscribe ?? subscribeNothing,
    () => store?.getState().missed === 'silent',
  );

  return (
    <>
      {step && `${step} · `}
      <Typography
        component='span'
        variant='inherit'
        sx={{ color: silent ? 'warning.main' : undefined }}
      >
        {microphone}
      </Typography>
    </>
  );
};
