import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

export const tellStoppedTake = (store: Store<EngineState>) => {
  store.update((state) => {
    const told =
      state.takeRefusal !== undefined ||
      state.outputClosed ||
      state.statuses.player === 'error';
    if (!told) {
      state.takeRefusal = 'stopped';
    }
  });
};

export const hideStoppedTake = (state: EngineState) => {
  if (state.takeRefusal === 'stopped') {
    state.takeRefusal = undefined;
  }
};
