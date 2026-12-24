import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

export const tryWakeOutput = async (
  outputClock: Pick<EngineOutputClock, 'wake'>,
) => {
  try {
    await outputClock.wake();
    return true;
  } catch (error) {
    console.error('The output did not wake', error);
    return false;
  }
};

export const wakeOutput = async (
  store: Store<EngineState>,
  outputClock: Pick<EngineOutputClock, 'wake'>,
  isWanted = () => true,
) => {
  const woken = await tryWakeOutput(outputClock);
  if (!woken && isWanted()) {
    store.update((state) => {
      state.outputClosed = true;
    });
  }
  return woken;
};
