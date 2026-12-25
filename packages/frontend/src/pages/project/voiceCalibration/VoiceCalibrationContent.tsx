import MicIcon from '@mui/icons-material/Mic';
import { Box, Button, Stack, useMediaQuery } from '@mui/material';
import { type api } from '@musetric/api';
import { resolveAudioInputDevice } from '@musetric/audio/recording';
import { type FC, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useStore } from 'zustand';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { CalibrationDetails } from '../calibration/CalibrationDetails.js';
import {
  type CalibrationAction,
  CalibrationFrame,
} from '../calibration/CalibrationFrame.js';
import { useCalibrationStep } from '../calibration/useCalibrationStep.js';
import { type CalibrationPrompt, getAskedTake } from '../store.js';
import { SubtitleList } from '../subtitle/SubtitleList.js';
import { CalibrationPicture } from './CalibrationPicture.js';
import { createCalibrationWords } from './calibrationPieces.js';
import { PieceListening } from './PieceListening.js';
import { SongLine } from './SongLine.js';
import { useVoiceCalibrationMessage } from './useVoiceCalibrationMessage.js';
import { keepVoiceNumber, useVoiceNumberByHand } from './useVoiceNumber.js';
import {
  isSinging,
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
  numberShown: boolean,
  finish: Required<CalibrationAction>,
): StepActions => {
  const { t } = useTranslation();
  const sing = () => {
    void calibration.sing();
  };
  const byHand = {
    label: t('pages.project.calibration.byHand.open'),
    onClick: calibration.toggleByHand,
  };
  const tryAgain: StepActions = {
    primary: {
      label: t('pages.project.calibration.tryAgain'),
      onClick: sing,
    },
    secondary: byHand,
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
      secondary: byHand,
    },
    singing,
    measuring: singing,
    done: {
      primary: finish,
      secondary: {
        label: t('pages.project.voiceCalibration.again'),
        onClick: calibration.again,
      },
    },
    short: tryAgain,
    silent: tryAgain,
  };
  return numberShown
    ? {
        primary: {
          label: finish.label,
          onClick: () => {
            keepVoiceNumber();
            finish.onClick();
          },
        },
        secondary: {
          label: t('pages.project.voiceCalibration.byHand.sing'),
          onClick: calibration.toggleByHand,
        },
      }
    : actions[step];
};

export type VoiceCalibrationContentProps = {
  prompt: CalibrationPrompt;
  calibration: VoiceCalibration;
  subtitle: api.subtitle.Segment[];
  lead: api.leadLoudness.get.Response;
  songGainDb: number;
  onFinish: () => void;
  onClose: () => void;
};

export const VoiceCalibrationContent: FC<VoiceCalibrationContentProps> = (
  props,
) => {
  const { prompt, calibration, subtitle, lead, songGainDb } = props;
  const { onFinish, onClose } = props;
  const { t } = useTranslation();
  const state = useStore(calibration.store);
  const { step, listening, byHand } = state;
  const numberShown = byHand && (step === 'ask' || step === 'done');
  const upright = useMediaQuery((theme) => theme.breakpoints.down('sm'));
  const message = useVoiceCalibrationMessage(state);
  const actions = useStepActions(calibration, step, numberShown, {
    label: getAskedTake(prompt)
      ? t('pages.project.calibration.start')
      : t('pages.project.calibration.done'),
    onClick: () => {
      calibration.keep();
      onFinish();
    },
  });
  const wayStep = useCalibrationStep(prompt);
  const set = useEngineStore((engineState) => engineState.voiceLevel.set);
  const input = useEngineStore((engineState) =>
    resolveAudioInputDevice(engineState.audioDevices, {
      explicitDeviceId: engineState.microphoneDeviceId,
    }),
  );
  const number = useVoiceNumberByHand(step === 'done');
  const words = useMemo(
    () => createCalibrationWords(calibration, subtitle),
    [calibration, subtitle],
  );

  return (
    <CalibrationFrame
      layout='song'
      title={t('pages.project.audioSettings.voiceLevel.title')}
      step={wayStep}
      device={{
        icon: <MicIcon fontSize='small' />,
        name:
          input?.label || t('pages.project.voiceCalibration.thisMicrophone'),
        state:
          set || numberShown
            ? number.text
            : t('pages.project.audioSettings.voiceLevel.unset'),
        set,
      }}
      details={
        <CalibrationDetails
          open={numberShown}
          disabled={isSinging(step)}
          onToggle={calibration.toggleByHand}
        />
      }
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
        ) : (
          numberShown && (
            <Button
              startIcon={<MicIcon />}
              onClick={() => {
                void calibration.sing();
              }}
            >
              {t('pages.project.voiceCalibration.byHand.check')}
            </Button>
          )
        )
      }
      message={message}
      number={numberShown ? number : undefined}
      primary={actions.primary}
      secondary={actions.secondary}
      closeDisabled={false}
      onClose={onClose}
    />
  );
};
