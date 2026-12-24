import { guardLeaving } from '@musetric/spa-router';
import { engine } from '../../../engine/engine.js';
import { leaveLoop } from './loopActions.js';

export const guardTries = (): (() => void) =>
  guardLeaving((go) => {
    const { loopTries, loopTryPhase } = engine.store.get();
    if (loopTries.length === 0 && loopTryPhase === undefined) {
      return false;
    }
    void leaveLoop({ kind: 'away', go });
    return true;
  });
