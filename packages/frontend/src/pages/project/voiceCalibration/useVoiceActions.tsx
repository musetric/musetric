import MicIcon from '@mui/icons-material/Mic';
import StopRoundedIcon from '@mui/icons-material/StopRounded';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationAction } from '../calibration/CalibrationFrame.js';
import { type FrameAction } from '../calibration/HandleFrame.js';

export type SingingWindow = {
  running: boolean;
  missed: boolean;
  again: boolean;
  turned: boolean;
  sing: () => void;
  stop: () => void;
  keep: () => void;
};

export type VoiceActions = {
  sound: FrameAction;
  wayOn: FrameAction;
};

export const useVoiceActions = (
  singing: SingingWindow,
  finish: Required<CalibrationAction>,
): VoiceActions => {
  const { running, missed, again, turned, sing, stop, keep } = singing;
  const { t } = useTranslation();
  const { set, singerGainDb, refused } = useEngineStore(
    (state) => state.voiceLevel,
  );
  if (running) {
    return {
      sound: {
        label: t('pages.project.voiceCalibration.stop'),
        icon: <StopRoundedIcon color='error' />,
        next: false,
        onClick: stop,
      },
      wayOn: { label: finish.label, next: false },
    };
  }
  const ready = refused || (singerGainDb !== undefined && !missed);
  return {
    sound: {
      label: again
        ? t('pages.project.voiceCalibration.again')
        : t('pages.project.voiceCalibration.sing'),
      icon: <MicIcon />,
      next: !ready,
      onClick: refused ? undefined : sing,
    },
    wayOn: {
      label: finish.label,
      next: ready,
      onClick:
        ready || set || turned
          ? () => {
              keep();
              finish.onClick();
            }
          : undefined,
    },
  };
};
