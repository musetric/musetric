import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

const isSoundHalted = (state: EngineState) =>
  state.transport.playing && !state.transport.busy && !state.outputRunning;

export type StopWhenHaltedOptions = {
  store: Store<EngineState>;
  followOutputState: () => void;
  stop: () => void;
};

export const stopWhenHalted = (options: StopWhenHaltedOptions): void => {
  const { store, followOutputState, stop } = options;
  store.subscribe(isSoundHalted, (halted) => {
    if (!halted) {
      return;
    }
    queueMicrotask(() => {
      followOutputState();
      if (isSoundHalted(store.get())) {
        stop();
      }
    });
  });
};
