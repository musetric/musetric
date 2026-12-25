import { type FC, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { SheetDialog } from '../../../components/window/SheetDialog.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';
import { CalibrationContent } from './CalibrationContent.js';
import { calibrationWidth } from './CalibrationFrame.js';
import { useCalibrationStep } from './useCalibrationOrder.js';

export const CalibrationDialog: FC = () => {
  const { t } = useTranslation();
  const prompt = useProjectStore((state) => state.calibrationPrompt);
  const setPrompt = useProjectStore((state) => state.setCalibrationPrompt);
  const audioSettingsOpen = useProjectStore((state) => state.audioSettingsOpen);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const closeDisabled = useEngineStore((state) => state.calibrating);
  const step = useCalibrationStep('timing');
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

  if (!open) {
    return undefined;
  }

  return (
    <SheetDialog
      open
      width={calibrationWidth}
      title={t('pages.project.audioSettings.timing.title')}
      caption={step}
      closeDisabled={closeDisabled}
      onClose={close}
    >
      <CalibrationContent prompt={prompt} onClose={close} />
    </SheetDialog>
  );
};
