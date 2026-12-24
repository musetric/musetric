import { voiceSpectrumRange } from '@musetric/spectrogram';
import { useQuery } from '@tanstack/react-query';
import { type FC, useEffect, useRef } from 'react';
import { endpoints } from '../../../api/index.js';
import { engine } from '../../../engine/engine.js';
import { useSettingsStore } from '../settings/store.js';

export type VoiceRangeSyncProps = {
  projectId: number;
  leadSpectrogramGainDb: number;
};

export const VoiceRangeSync: FC<VoiceRangeSyncProps> = (props) => {
  const { projectId, leadSpectrogramGainDb } = props;
  const leadPitchQuery = useQuery(endpoints.leadPitch.get(projectId));
  const appliedRef = useRef(false);

  useEffect(() => {
    if (appliedRef.current) return;
    if (leadPitchQuery.status === 'pending') return;
    appliedRef.current = true;
    if (leadPitchQuery.status === 'error') return;
    const { minDecibel, visual } = useSettingsStore.getState();
    engine.view.setLeadVoice({
      line: leadPitchQuery.data.line,
      spectrumRange: voiceSpectrumRange({
        voiceRange: leadPitchQuery.data,
        gainDb: leadSpectrogramGainDb,
        minDecibel,
        visual,
      }),
    });
  }, [leadPitchQuery.status, leadPitchQuery.data, leadSpectrogramGainDb]);

  useEffect(
    () => () => {
      appliedRef.current = false;
      engine.view.setLeadVoice(undefined);
    },
    [],
  );

  return undefined;
};
