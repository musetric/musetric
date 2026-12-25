import { isClockNeeded } from '../audioOutput/clockNeed.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { recheckLimitMs } from './delayWatch.js';

const readPairHeard = (state: EngineStoreState) =>
  state.latencyUnheard && state.outputRunning && isClockNeeded(state)
    ? state.latencyDevicePairKey
    : undefined;

export const settleUnheardDelay = (store: Store<EngineStoreState>): void => {
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  store.subscribe(readPairHeard, (pairKey) => {
    clearTimeout(timer);
    if (pairKey === undefined) {
      return;
    }
    timer = setTimeout(() => {
      store.update((state) => {
        state.latencyUnheard = false;
      });
    }, recheckLimitMs);
  });
};
