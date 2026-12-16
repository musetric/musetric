import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

export const tellUnrecordedTake = (
  store: Store<EngineState>,
  reason: 'stopped' | 'unstarted',
) => {
  store.update((state) => {
    const told =
      state.takeRefusal !== undefined ||
      state.outputClosed ||
      state.statuses.player === 'error';
    if (!told) {
      state.takeRefusal = reason;
    }
  });
};

export const hideUnrecordedTake = (state: EngineState) => {
  if (state.takeRefusal === 'stopped' || state.takeRefusal === 'unstarted') {
    state.takeRefusal = undefined;
  }
};
