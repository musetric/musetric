import { useTranslation } from 'react-i18next';
import { type CalibrationAction } from '../calibration/CalibrationFrame.js';
import { keepVoiceNumber } from './useVoiceNumber.js';
import { type VoiceCalibration } from './voiceCalibration.js';
import { type VoiceScene } from './voiceScene.js';

export type VoiceActions = {
  secondary: CalibrationAction;
  primary?: CalibrationAction;
};

export const useVoiceActions = (
  calibration: VoiceCalibration,
  scene: VoiceScene,
  finish: Required<CalibrationAction>,
): VoiceActions => {
  const { t } = useTranslation();
  const sing = () => {
    void calibration.sing();
  };
  const manual = {
    label: t('pages.project.calibration.byHand.open'),
    onClick: calibration.setByHand,
  };
  const stop: VoiceActions = {
    secondary: {
      label: t('pages.project.voiceCalibration.stop'),
      onClick: calibration.stop,
    },
  };
  const again: VoiceActions = {
    secondary: manual,
    primary: {
      label: t('pages.project.voiceCalibration.again'),
      onClick: sing,
    },
  };
  const last: VoiceActions = { secondary: manual, primary: finish };
  const actions: Record<VoiceScene, VoiceActions> = {
    ask: {
      secondary: manual,
      primary: {
        label: t('pages.project.voiceCalibration.sing.button'),
        onClick: sing,
      },
    },
    lines: {
      secondary: {
        label: t('pages.project.voiceCalibration.lines.back'),
        onClick: calibration.leavePicking,
      },
      primary: {
        label: t('pages.project.voiceCalibration.lines.take'),
        onClick: calibration.takePicked,
      },
    },
    count: stop,
    sing: stop,
    set: last,
    limit: last,
    silent: again,
    short: again,
    broken: again,
    hand: {
      secondary: {
        label: t('pages.project.voiceCalibration.hand.sing'),
        onClick: calibration.singInstead,
      },
      primary: {
        label: finish.label,
        onClick: () => {
          keepVoiceNumber();
          finish.onClick();
        },
      },
    },
    heard: {
      secondary: {
        label: t('pages.project.voiceCalibration.heard.match'),
        onClick: calibration.matchSinger,
      },
      primary: finish,
    },
  };
  return actions[scene];
};
