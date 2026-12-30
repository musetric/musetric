import MicIcon from '@mui/icons-material/Mic';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type FrameActions } from '../calibration/FrameButtons.js';
import { type CalibrationLeavingWords } from '../calibration/useCalibrationOrder.js';

export type SingingWindow = {
  running: boolean;
  broken: boolean;
  missed: boolean;
  again: boolean;
  turned: boolean;
  sing: () => void;
  stop: () => void;
  keep: () => void;
};

export type VoiceFinish = CalibrationLeavingWords & {
  leave: () => void;
};

export const useVoiceActions = (
  singing: SingingWindow,
  finish: VoiceFinish,
): FrameActions => {
  const { running, broken, missed, again, turned } = singing;
  const { sing, stop, keep } = singing;
  const { t } = useTranslation();
  const { set, refused, singerGainDb } = useEngineStore(
    (state) => state.voiceLevel,
  );
  if (running) {
    return {
      step: {
        label: t('pages.project.voiceCalibration.stop'),
        icon: <StopRoundedIcon color='error' />,
        stops: true,
        onClick: stop,
      },
    };
  }
  const goOn = () => {
    keep();
    finish.leave();
  };
  const next = { label: finish.label, onClick: goOn };
  if (refused) {
    return { step: next };
  }
  const ready = !broken && (turned || (set && !missed));
  const sungBefore = broken || again || singerGainDb !== undefined;
  const singAction = {
    label: sungBefore
      ? t('pages.project.voiceCalibration.again')
      : t('pages.project.voiceCalibration.sing'),
    icon: <MicIcon />,
    onClick: sing,
  };
  if (ready) {
    return { step: next, aside: singAction };
  }
  return {
    step: singAction,
    aside:
      set || broken ? { label: finish.skipLabel, onClick: goOn } : undefined,
  };
};
