import { type FC, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { SheetWindow } from '../../../components/window/SheetWindow.js';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { CalibrationContent } from './CalibrationContent.js';
import { calibrationWidth } from './frameSizes.js';
import { useCalibrationStep } from './useCalibrationOrder.js';
import { useCalibrationSetup } from './useCalibrationSetup.js';

export const CalibrationDialog: FC = () => {
  const { t } = useTranslation();
  const prompt = useProjectStore((state) => state.calibrationPrompt);
  const setPrompt = useProjectStore((state) => state.setCalibrationPrompt);
  const audioSettingsOpen = useProjectStore((state) => state.audioSettingsOpen);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const step = useCalibrationStep('timing');
  const { outputLabel } = useCalibrationSetup();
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
    <SheetWindow
      open
      contentWidth={calibrationWidth}
      title={t('pages.project.audioSettings.timing.title')}
      caption={step ? `${step} \u00b7 ${outputLabel}` : outputLabel}
      onClose={close}
    >
      <CalibrationContent prompt={prompt} onClose={close} />
    </SheetWindow>
  );
};
