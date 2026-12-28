import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { type TakeSong } from '../takeSong.js';
import { openVoiceCalibration } from './openVoiceCalibration.js';

export const calibrateAnew = (song: TakeSong): void => {
  const showLevel = engine.voiceLevel.holdUnset();
  openVoiceCalibration('take', song);
  const unwatch = useProjectStore.subscribe(
    (state) => state.voiceCalibrationPrompt ?? state.voiceLevelPrompt,
    (prompt) => {
      if (prompt === undefined) {
        unwatch();
        showLevel();
      }
    },
  );
};
