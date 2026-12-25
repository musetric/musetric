import BluetoothIcon from '@mui/icons-material/Bluetooth';
import HeadphonesIcon from '@mui/icons-material/Headphones';
import SpeakerIcon from '@mui/icons-material/Speaker';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { type AudioOutputSourceKind } from '@musetric/audio/recording';
import { type FC, type ReactNode } from 'react';
import { type CalibrationPrompt } from '../store.js';
import { CalibrationFigure } from './CalibrationFigure.js';
import {
  type CalibrationAction,
  CalibrationFrame,
} from './CalibrationFrame.js';
import { TimingMiddle } from './TimingMiddle.js';
import { useCalibrationFlow } from './useCalibrationFlow.js';
import { useCalibrationMessage } from './useCalibrationMessage.js';
import { useCalibrationSetup } from './useCalibrationSetup.js';
import { useLastTake } from './useLastTake.js';
import { useNumberByHand } from './useNumberByHand.js';
import { useSungTakeMessages } from './useSungTakeMessages.js';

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
  const { phase, sungTake, primary, secondary, again } = useCalibrationFlow(
    prompt,
    onClose,
  );
  const { kind, place, spot, texts, outputLabel } = useCalibrationSetup();
  const headphones = place === 'headphones';
  const number = useNumberByHand();
  const lastTake = useLastTake(phase === 'byHand');
  const usual = useCalibrationMessage({
    phase,
    texts,
    headphones,
    valueMs: number.value,
    lastTake,
  });
  const takeMessages = useSungTakeMessages(headphones);
  const afterListening = (action: CalibrationAction): CalibrationAction => {
    const { label, onClick } = action;
    return {
      label,
      onClick:
        onClick && lastTake
          ? () => {
              void lastTake.stop().then(onClick);
            }
          : onClick,
    };
  };

  return (
    <CalibrationFrame
      device={{ icon: outputIcons[kind], name: outputLabel }}
      middle={
        <TimingMiddle
          phase={phase}
          figure={
            <CalibrationFigure
              spot={spot}
              place={place}
              animated
              label={texts.figure}
            />
          }
          number={number}
          lastTake={lastTake}
          onAgain={again}
        />
      }
      message={sungTake ? takeMessages[sungTake] : usual}
      primary={primary && afterListening(primary)}
      secondary={afterListening(secondary)}
    />
  );
};
