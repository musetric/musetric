import { type api } from '@musetric/api';
import { useQuery } from '@tanstack/react-query';
import { type FC, useEffect, useMemo } from 'react';
import { endpoints } from '../../../api/index.js';
import { SheetDialog } from '../../../components/SheetDialog.js';
import { calibrationWidth } from '../calibration/CalibrationFrame.js';
import { startTake } from '../calibration/takeActions.js';
import { getAskedTake, useProjectStore } from '../store.js';
import { createVoiceCalibration } from './voiceCalibration.js';
import { VoiceCalibrationContent } from './VoiceCalibrationContent.js';

export type VoiceCalibrationDialogProps = {
  project: api.project.Item;
};

export const VoiceCalibrationDialog: FC<VoiceCalibrationDialogProps> = (
  props,
) => {
  const { project } = props;
  const songGainDb = project.audioAnalysis?.sourceGainDb ?? 0;
  const subtitle = useQuery(endpoints.subtitle.get(project.id)).data;
  const lead = useQuery(endpoints.leadLoudness.get(project.id)).data;
  const prompt = useProjectStore((state) => state.voiceCalibrationPrompt);
  const setPrompt = useProjectStore((state) => state.setVoiceCalibrationPrompt);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const calibration = useMemo(
    () =>
      subtitle &&
      lead &&
      createVoiceCalibration({
        projectId: project.id,
        subtitle,
        lead,
        songGainDb,
      }),
    [project.id, subtitle, lead, songGainDb],
  );
  const open = prompt !== undefined;

  useEffect(
    () => (open ? calibration?.open() : undefined),
    [open, calibration],
  );

  const close = () => {
    setPrompt(undefined);
    if (prompt === 'settings') {
      setAudioSettingsOpen(true);
    }
  };

  const finish = () => {
    const take = getAskedTake(prompt);
    close();
    if (take && calibration && subtitle) {
      void calibration.whenBack().then(() => {
        startTake(take, { projectId: project.id, subtitle, lead });
      });
    }
  };

  return (
    <SheetDialog open={open} width={calibrationWidth} onClose={close}>
      {prompt && subtitle && lead && calibration && (
        <VoiceCalibrationContent
          prompt={prompt}
          calibration={calibration}
          subtitle={subtitle}
          lead={lead}
          songGainDb={songGainDb}
          onFinish={finish}
          onClose={close}
        />
      )}
    </SheetDialog>
  );
};
