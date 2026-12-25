import { engine } from '../../../engine/engine.js';
import { type CalibrationPrompt, useProjectStore } from '../store.js';
import { type TakeSong } from '../takeSong.js';

const canSingPiece = (song: TakeSong) =>
  song.lead !== undefined &&
  song.subtitle.some((segment) => segment.words.length > 0) &&
  !engine.store.get().voiceLevel.songReachesMicrophone;

export const openVoiceCalibration = (
  prompt: CalibrationPrompt,
  song: TakeSong,
  follows = false,
): void => {
  const { setAudioSettingsOpen, setVoiceCalibrationPrompt } =
    useProjectStore.getState();
  if (!canSingPiece(song)) {
    useProjectStore.getState().setVoiceLevelPrompt(prompt, follows);
    return;
  }
  setAudioSettingsOpen(false);
  setVoiceCalibrationPrompt(prompt, follows);
};
