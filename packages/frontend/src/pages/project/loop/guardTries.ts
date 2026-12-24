import { guardLeaving } from '@musetric/spa-router';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { leaveLoop } from './loopActions.js';

export const guardTries = (): (() => void) =>
  guardLeaving((go) => {
    const { voiceCalibrationPrompt, setVoiceCalibrationPrompt } =
      useProjectStore.getState();
    if (voiceCalibrationPrompt) {
      setVoiceCalibrationPrompt(undefined);
      return true;
    }
    const { loopTries, loopTryPhase } = engine.store.get();
    if (loopTries.length === 0 && loopTryPhase === undefined) {
      return false;
    }
    void leaveLoop({ kind: 'away', go });
    return true;
  });
