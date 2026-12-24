import { useQuery } from '@tanstack/react-query';
import { endpoints } from '../../../api/index.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore, type VoiceCalibrationPrompt } from '../store.js';

export const useOpenVoiceCalibration = (
  projectId: number,
): ((prompt: VoiceCalibrationPrompt) => void) => {
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const lead = useQuery(endpoints.leadLoudness.get(projectId)).data;
  const songReachesMicrophone = useEngineStore(
    (state) => state.voiceLevel.songReachesMicrophone,
  );
  const openVoiceLevel = useProjectStore((state) => state.openVoiceLevel);
  const setAudioSettingsOpen = useProjectStore(
    (state) => state.setAudioSettingsOpen,
  );
  const setPrompt = useProjectStore((state) => state.setVoiceCalibrationPrompt);
  const hasWords = subtitle?.some((segment) => segment.words.length > 0);

  return (prompt) => {
    if (!hasWords || !lead || songReachesMicrophone) {
      openVoiceLevel();
      return;
    }
    setAudioSettingsOpen(false);
    setPrompt(prompt);
  };
};
