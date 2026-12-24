import { type FC, useEffect } from 'react';
import { SheetDialog } from '../../../components/SheetDialog.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { CalibrationContent } from './CalibrationContent.js';
import { calibrationWidth } from './CalibrationFrame.js';

export const CalibrationDialog: FC = () => {
  const prompt = useProjectStore((state) => state.calibrationPrompt);
  const setPrompt = useProjectStore((state) => state.setCalibrationPrompt);
  const audioSettingsOpen = useProjectStore((state) => state.audioSettingsOpen);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const closeDisabled = useEngineStore((state) => state.calibrating);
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
    <SheetDialog
      open={open}
      width={calibrationWidth}
      onClose={closeDisabled ? undefined : close}
    >
      {prompt && (
        <CalibrationContent
          prompt={prompt}
          closeDisabled={closeDisabled}
          onClose={close}
        />
      )}
    </SheetDialog>
  );
};
