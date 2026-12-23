import { subscribeSystemBack } from '../../../app/systemBack.js';
import { engine } from '../../../engine/engine.js';
import { leaveLoop } from './loopActions.js';

export const subscribeLoopBack = (): (() => void) =>
  subscribeSystemBack((event) => {
    if (!engine.store.get().range) {
      return;
    }
    event.preventDefault();
    void leaveLoop();
  });
