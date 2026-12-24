import BluetoothIcon from '@mui/icons-material/Bluetooth';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import HeadphonesIcon from '@mui/icons-material/Headphones';
import SpeakerIcon from '@mui/icons-material/Speaker';
import VolumeUpIcon from '@mui/icons-material/VolumeUp';
import { Button } from '@mui/material';
import { type AudioOutputSourceKind } from '@musetric/audio/recording';
import { type FC, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useTimingStatus } from '../audioSettings/useTimingStatus.js';
import { type CalibrationPrompt } from '../store.js';
import { CalibrationFigure } from './CalibrationFigure.js';
import { CalibrationFrame } from './CalibrationFrame.js';
import { CalibrationGauge } from './CalibrationGauge.js';
import { CalibrationHandWaves } from './CalibrationHandWaves.js';
import { CalibrationLegend } from './CalibrationLegend.js';
import { CalibrationListen } from './CalibrationListen.js';
import { CalibrationTakeWaves } from './CalibrationTakeWaves.js';
import { CalibrationVolume } from './CalibrationVolume.js';
import { CalibrationWaves } from './CalibrationWaves.js';
import {
  type CalibrationPhase,
  useCalibrationFlow,
} from './useCalibrationFlow.js';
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

const underThumbMs = 15;

const isMarkSeen = (value: number, mark: number | undefined): boolean =>
  mark !== undefined && Math.abs(value - mark) > underThumbMs;

export type CalibrationContentProps = {
  prompt: CalibrationPrompt;
  closeDisabled: boolean;
  onClose: () => void;
};

export const CalibrationContent: FC<CalibrationContentProps> = (props) => {
  const { prompt, closeDisabled, onClose } = props;
  const { t } = useTranslation();
  const flow = useCalibrationFlow(prompt, onClose);
  const { phase, sungTake, primary, secondary, toggleByHand } = flow;
  const { kind, place, spot, texts, outputLabel } = useCalibrationSetup();
  const headphones = place === 'headphones';
  const usual = useCalibrationMessage(phase, texts, headphones);
  const takeMessages = useSungTakeMessages(headphones);
  const message = sungTake ? takeMessages[sungTake] : usual;
  const { source, seconds } = useTimingStatus();
  const set = source !== 'estimated';
  const measuring = phase === 'measuring';
  const byHand = phase === 'byHand';
  const number = useNumberByHand(message);
  const lastTake = useLastTake(byHand);

  const figures: Partial<Record<CalibrationPhase, ReactNode>> = {
    done: <CalibrationWaves />,
    byHand: lastTake ? (
      <CalibrationTakeWaves
        {...lastTake}
        onDrag={(laterSeconds) => {
          const earlier = lastTake.laterSeconds - laterSeconds;
          number.onChange(
            number.value + (earlier * 1000) / lastTake.tempoRatio,
          );
        }}
      />
    ) : (
      <CalibrationHandWaves />
    ),
  };
  const row = lastTake ? (
    <CalibrationListen {...lastTake} />
  ) : (
    <CalibrationLegend
      gray={t('pages.project.calibration.waves.played')}
      blue={t('pages.project.calibration.waves.heard')}
    />
  );
  const hold = (
    <CalibrationFigure
      spot={spot}
      place={place}
      animated={!measuring}
      label={texts.figure}
    />
  );

  return (
    <CalibrationFrame
      layout='gauge'
      title={t('pages.project.audioSettings.timing.title')}
      device={{
        icon: outputIcons[kind],
        name: outputLabel,
        state:
          set || byHand
            ? t('pages.project.calibration.chip.set', { seconds })
            : t('pages.project.calibration.chip.needed'),
        set,
      }}
      details={
        <Button
          aria-expanded={byHand}
          disabled={measuring}
          onClick={toggleByHand}
          endIcon={
            <ExpandMoreRoundedIcon
              sx={{ transform: byHand ? 'rotate(180deg)' : undefined }}
            />
          }
          sx={{ ml: 'auto', color: 'text.secondary' }}
        >
          {t('pages.project.audioSettings.timing.details')}
        </Button>
      }
      figure={
        <CalibrationGauge phase={phase} figure={figures[phase] ?? hold} />
      }
      row={
        phase === 'done' || byHand ? row : <CalibrationVolume phase={phase} />
      }
      message={message}
      number={
        byHand
          ? {
              ...number,
              ...(lastTake && {
                mark: lastTake.fittingMs,
                note: isMarkSeen(number.value, lastTake.fittingMs)
                  ? t('pages.project.calibration.lastTake.fits')
                  : t('pages.project.calibration.lastTake.drag'),
              }),
            }
          : undefined
      }
      primary={
        lastTake
          ? {
              label: primary.label,
              onClick: () => {
                void lastTake.stop().then(primary.onClick);
              },
            }
          : primary
      }
      secondary={secondary}
      closeDisabled={closeDisabled}
      onClose={onClose}
    />
  );
};
