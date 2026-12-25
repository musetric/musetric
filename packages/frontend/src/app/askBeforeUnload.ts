import { type EngineState } from '@musetric/engine';
import { engine } from '../engine/engine.js';

const holdsTries = (state: EngineState): boolean =>
  state.songAside
    ? state.songAside.loopTries.length > 0
    : state.loopTries.length > 0 || state.loopTryPhase === 'writing';

const holdsSinging = (state: EngineState): boolean =>
  state.takeUndelivered || holdsTries(state);

const ask = (event: BeforeUnloadEvent) => {
  event.preventDefault();
};

export const askBeforeUnload = (): void => {
  const follow = () => {
    if (holdsSinging(engine.store.get())) {
      window.addEventListener('beforeunload', ask);
    } else {
      window.removeEventListener('beforeunload', ask);
    }
  };
  follow();
  engine.store.subscribe(holdsSinging, follow);
};
