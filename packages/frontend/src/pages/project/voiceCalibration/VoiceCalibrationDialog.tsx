import { type api } from '@musetric/api';
import { useQuery } from '@tanstack/react-query';
import { type FC, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { SheetDialog } from '../../../components/window/SheetDialog.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { calibrationWidth } from '../calibration/frameSizes.js';
import {
  useCalibrationLeaving,
  useCalibrationStep,
} from '../calibration/useCalibrationOrder.js';
import { useProjectStore } from '../store.js';
import { SingAlongContent } from './SingAlongContent.js';
import { createVoiceCalibration } from './voiceCalibration.js';
import { VoiceCalibrationContent } from './VoiceCalibrationContent.js';

export type VoiceCalibrationDialogProps = {
  project: api.project.Item;
};

export const VoiceCalibrationDialog: FC<VoiceCalibrationDialogProps> = (
  props,
) => {
  const { project } = props;
  const { t } = useTranslation();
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
  const leaving = useCalibrationLeaving('voice', prompt);
  const step = useCalibrationStep('voice');
  const songReaches = useEngineStore(
    (state) => state.voiceLevel.songReachesMicrophone,
  );
  const open = prompt !== undefined;

  useEffect(
    () => (open && !songReaches ? calibration?.open() : undefined),
    [open, songReaches, calibration],
  );

  const close = () => {
    setPrompt(undefined);
    if (prompt === 'settings') {
      setAudioSettingsOpen(true);
    }
  };

  const finish = () => {
    close();
    if (!calibration || !subtitle) {
      return;
    }
    const song = { projectId: project.id, subtitle, lead };
    if (leaving.end === 'next') {
      leaving.leave(song);
      return;
    }
    void calibration.whenBack().then(() => {
      leaving.leave(song);
    });
  };

  if (!open) {
    return undefined;
  }

  return (
    <SheetDialog
      open
      width={calibrationWidth}
      title={t('pages.project.audioSettings.voiceLevel.title')}
      caption={step}
      onClose={close}
    >
      {songReaches && (
        <SingAlongContent
          lead={lead}
          fromSettings={prompt === 'settings'}
          finish={{ label: leaving.label, onClick: finish }}
        />
      )}
      {!songReaches && subtitle && lead && calibration && (
        <VoiceCalibrationContent
          finishLabel={leaving.label}
          calibration={calibration}
          subtitle={subtitle}
          lead={lead}
          songGainDb={songGainDb}
          fromSettings={prompt === 'settings'}
          onFinish={finish}
        />
      )}
    </SheetDialog>
  );
};
