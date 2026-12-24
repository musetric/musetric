import { guardLeaving } from '@musetric/spa-router';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';
import { leaveLoop } from './loopActions.js';

export const guardTries = (): (() => void) =>
  guardLeaving((go) => {
    const { voiceCalibrationPrompt, setVoiceCalibrationPrompt } =
      useProjectStore.getState();
    const { loopLeaving, setLoopLeaving } = useProjectStore.getState();
    if (voiceCalibrationPrompt) {
      return () => {
        setVoiceCalibrationPrompt(undefined);
      };
    }
    if (loopLeaving?.phase === 'asked') {
      return () => {
        setLoopLeaving(undefined);
      };
    }
    const { loopTries, loopTryPhase, songAside } = engine.store.get();
    if (songAside) {
      return () => undefined;
    }
    if (loopTries.length === 0 && loopTryPhase === undefined) {
      return undefined;
    }
    return () => {
      void leaveLoop({ kind: 'away', go });
    };
  });
