import BluetoothIcon from '@mui/icons-material/Bluetooth';
import HeadphonesIcon from '@mui/icons-material/Headphones';
import SpeakerIcon from '@mui/icons-material/Speaker';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { type AudioOutputSourceKind } from '@musetric/audio/recording';
import { type FC, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useTimingStatus } from '../audioSettings/useTimingStatus.js';
import { type CalibrationPrompt } from '../store.js';
import { CalibrationFigure } from './CalibrationFigure.js';
import { CalibrationFrame } from './CalibrationFrame.js';
import { CalibrationGauge } from './CalibrationGauge.js';
import { CalibrationLegend } from './CalibrationLegend.js';
import { CalibrationVolume } from './CalibrationVolume.js';
import { CalibrationWaves } from './CalibrationWaves.js';
import { TimingDetails } from './TimingDetails.js';
import { useCalibrationFlow } from './useCalibrationFlow.js';
import { useCalibrationMessage } from './useCalibrationMessage.js';
import { useCalibrationSetup } from './useCalibrationSetup.js';

const outputIcons: Record<AudioOutputSourceKind, ReactNode> = {
  bluetooth: <BluetoothIcon fontSize='small' />,
  wiredHeadset: <HeadphonesIcon fontSize='small' />,
  builtIn: <SpeakerIcon fontSize='small' />,
  unknown: <VolumeUpIcon fontSize='small' />,
};

export type CalibrationContentProps = {
  prompt: CalibrationPrompt;
  onClose: () => void;
};

export const CalibrationContent: FC<CalibrationContentProps> = (props) => {
  const { prompt, onClose } = props;
  const { t } = useTranslation();
  const { phase, primary, secondary } = useCalibrationFlow(prompt, onClose);
  const { kind, place, spot, texts, outputLabel } = useCalibrationSetup();
  const message = useCalibrationMessage(phase, texts, place === 'headphones');
  const { source, seconds } = useTimingStatus();
  const set = source !== 'estimated';
  const measuring = phase === 'measuring';

  return (
    <CalibrationFrame
      layout='gauge'
      title={t('pages.project.audioSettings.timing.title')}
      device={{
        icon: outputIcons[kind],
        name: outputLabel,
        state: set
          ? t('pages.project.calibration.chip.set', { seconds })
          : t('pages.project.calibration.chip.needed'),
        set,
      }}
      details={<TimingDetails disabled={measuring} />}
      figure={
        <CalibrationGauge
          phase={phase}
          figure={
            phase === 'done' ? (
              <CalibrationWaves />
            ) : (
              <CalibrationFigure
                spot={spot}
                place={place}
                animated={!measuring}
                label={texts.figure}
              />
            )
          }
        />
      }
      row={
        phase === 'done' ? (
          <CalibrationLegend />
        ) : (
          <CalibrationVolume phase={phase} />
        )
      }
      message={message}
      primary={primary}
      secondary={secondary}
      closeDisabled={measuring}
      onClose={onClose}
    />
  );
};
