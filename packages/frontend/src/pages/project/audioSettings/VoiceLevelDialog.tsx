import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { SheetDialog } from '../../../components/window/SheetDialog.js';
import { calibrationWidth } from '../calibration/frameSizes.js';
import {
  useCalibrationLeaving,
  useCalibrationStep,
} from '../calibration/useCalibrationOrder.js';
import { useProjectStore } from '../store.js';
import { useTakeSong } from '../takeSong.js';
import { SingAlongContent } from '../voiceCalibration/SingAlongContent.js';

export type VoiceLevelDialogProps = {
  projectId: number;
};

export const VoiceLevelDialog: FC<VoiceLevelDialogProps> = (props) => {
  const { projectId } = props;
  const { t } = useTranslation();
  const song = useTakeSong(projectId);
  const prompt = useProjectStore((state) => state.voiceLevelPrompt);
  const setPrompt = useProjectStore((state) => state.setVoiceLevelPrompt);
  const step = useCalibrationStep('voice');
  const leaving = useCalibrationLeaving('voice', prompt);

  if (prompt === undefined) {
    return undefined;
  }

  const close = () => {
    setPrompt(undefined);
  };

  return (
    <SheetDialog
      open
      width={calibrationWidth}
      title={t('pages.project.audioSettings.voiceLevel.title')}
      caption={step}
      onClose={close}
    >
      <SingAlongContent
        lead={song.lead}
        fromSettings={prompt === 'settings'}
        finish={{
          label: leaving.label,
          onClick: () => {
            close();
            leaving.leave(song);
          },
        }}
      />
    </SheetDialog>
  );
};
