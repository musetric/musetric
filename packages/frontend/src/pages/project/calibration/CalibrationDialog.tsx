import { type FC, useEffect } from 'react';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { CalibrationContent } from './CalibrationContent.js';
import { CalibrationWindow } from './CalibrationWindow.js';

export const CalibrationDialog: FC = () => {
  const prompt = useProjectStore((state) => state.calibrationPrompt);
  const setPrompt = useProjectStore((state) => state.setCalibrationPrompt);
  const audioSettingsOpen = useProjectStore((state) => state.audioSettingsOpen);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const open = prompt !== undefined;

  useEffect(() => {
    if (!open || audioSettingsOpen) {
      return undefined;
    }
    return engine.calibration.openPreview();
  }, [open, audioSettingsOpen]);

  const close = () => {
    setPrompt(undefined);
    if (prompt === 'settings') {
      setAudioSettingsOpen(true);
    }
  };

  return (
    <CalibrationWindow open={open} onClose={close}>
      {prompt && <CalibrationContent prompt={prompt} onClose={close} />}
    </CalibrationWindow>
  );
};
