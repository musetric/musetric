import { type Store } from '../common/store.js';
import { hasJustStopped } from '../route/table.js';
import { type EngineState } from '../state.js';

export const tellUnrecordedTake = (
  store: Store<EngineState>,
  reason: 'stopped' | 'unstarted',
) => {
  store.update((state) => {
    const told =
      state.takeRefusal !== undefined ||
      hasJustStopped(state) ||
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

export const hideBrokenTake = (state: EngineState) => {
  if (state.takeRefusal === 'output' || state.takeRefusal === 'microphone') {
    state.takeRefusal = undefined;
  }
};
