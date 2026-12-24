import { type EngineState } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';

const holdsSinging = (state: EngineState): boolean =>
  state.songAside
    ? state.songAside.loopTries.length > 0
    : state.loopTries.length > 0 || state.loopTryPhase === 'writing';

const ask = (event: BeforeUnloadEvent) => {
  event.preventDefault();
};

export const askBeforeUnload = (): (() => void) => {
  const follow = () => {
    if (holdsSinging(engine.store.get())) {
      window.addEventListener('beforeunload', ask);
    } else {
      window.removeEventListener('beforeunload', ask);
    }
  };
  follow();
  const unsubscribe = engine.store.subscribe(holdsSinging, follow);
  return () => {
    unsubscribe();
    window.removeEventListener('beforeunload', ask);
  };
};
