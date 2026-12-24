import MicIcon from '@mui/icons-material/Mic';
import { Box, Stack, useMediaQuery } from '@mui/material';
import { type api } from '@musetric/api';
import { resolveAudioInputDevice } from '@musetric/audio/recording';
import { type FC, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import {
  type CalibrationAction,
  CalibrationFrame,
} from '../calibration/CalibrationFrame.js';
import { SubtitleList } from '../subtitle/SubtitleList.js';
import { CalibrationPicture } from './CalibrationPicture.js';
import { createCalibrationWords } from './calibrationPieces.js';
import { PieceListening } from './PieceListening.js';
import { SongLine } from './SongLine.js';
import { useVoiceCalibrationMessage } from './useVoiceCalibrationMessage.js';
import {
  type VoiceCalibration,
  type VoiceCalibrationStep,
} from './voiceCalibration.js';

type StepActions = {
  primary: CalibrationAction;
  secondary: CalibrationAction;
};

const useStepActions = (
  calibration: VoiceCalibration,
  step: VoiceCalibrationStep,
  onClose: () => void,
): StepActions => {
  const { t } = useTranslation();
  const sing = () => {
    void calibration.sing();
  };
  const leave = {
    label: t('pages.project.voiceCalibration.notNow'),
    onClick: onClose,
  };
  const tryAgain: StepActions = {
    primary: {
      label: t('pages.project.calibration.tryAgain'),
      onClick: sing,
    },
    secondary: leave,
  };
  const singing: StepActions = {
    primary: { label: t('pages.project.calibration.listening.button') },
    secondary: {
      label: t('pages.project.voiceCalibration.stop'),
      onClick: calibration.stop,
    },
  };
  const actions: Record<VoiceCalibrationStep, StepActions> = {
    ask: {
      primary: {
        label: t('pages.project.voiceCalibration.sing.button'),
        onClick: sing,
      },
      secondary: leave,
    },
    singing,
    measuring: singing,
    done: {
      primary: {
        label: t('pages.project.calibration.done'),
        onClick: onClose,
      },
      secondary: {
        label: t('pages.project.voiceCalibration.again'),
        onClick: calibration.again,
      },
    },
    short: tryAgain,
    silent: tryAgain,
  };
  return actions[step];
};

export type VoiceCalibrationContentProps = {
  calibration: VoiceCalibration;
  subtitle: api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  onClose: () => void;
};

export const VoiceCalibrationContent: FC<VoiceCalibrationContentProps> = (
  props,
) => {
  const { calibration, subtitle, lead, songGainDb, onClose } = props;
  const { t } = useTranslation();
  const state = useStore(calibration.store);
  const { step, listening } = state;
  const upright = useMediaQuery((theme) => theme.breakpoints.down('sm'));
  const message = useVoiceCalibrationMessage(state);
  const actions = useStepActions(calibration, step, onClose);
  const set = useEngineStore((engineState) => engineState.voiceLevel.set);
  const input = useEngineStore((engineState) =>
    resolveAudioInputDevice(engineState.audioDevices, {
      explicitDeviceId: engineState.microphoneDeviceId,
    }),
  );
  const words = useMemo(
    () => createCalibrationWords(calibration, subtitle),
    [calibration, subtitle],
  );

  return (
    <CalibrationFrame
      layout='song'
      title={t('pages.project.audioSettings.voiceLevel.title')}
      device={{
        icon: <MicIcon fontSize='small' />,
        name:
          input?.label || t('pages.project.voiceCalibration.thisMicrophone'),
        state: set
          ? t('pages.project.voiceCalibration.chip.set')
          : t('pages.project.audioSettings.voiceLevel.unset'),
        set,
      }}
      details={undefined}
      figure={
        <Stack sx={{ width: '100%', height: '100%', minHeight: 0 }}>
          <SongLine
            onGoTo={(share) => {
              const { duration } = engine.store.get();
              calibration.goTo(share * duration);
            }}
          />
          <CalibrationPicture
            calibration={calibration}
            state={state}
            lead={lead}
            songGainDb={songGainDb}
          />
          <Box sx={{ flex: 1, minHeight: 0, pt: 1 }}>
            <SubtitleList
              key={upright ? 'upright' : 'wide'}
              subtitle={subtitle}
              pieces={words}
            />
          </Box>
        </Stack>
      }
      row={
        step === 'done' ? (
          <PieceListening listening={listening} onListen={calibration.listen} />
        ) : undefined
      }
      message={message}
      primary={actions.primary}
      secondary={actions.secondary}
      closeDisabled={false}
      onClose={onClose}
    />
  );
};
