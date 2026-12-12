import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

export const wakeOutput = async (
  store: Store<EngineState>,
  outputClock: Pick<EngineOutputClock, 'wake'>,
) => {
  try {
    await outputClock.wake();
    return true;
  } catch (error) {
    console.error('The output did not wake', error);
    store.update((state) => {
      state.outputClosed = true;
    });
    return false;
  }
};
