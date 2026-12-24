import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';

const recheckLimitMs = 1000;

type StopWatching = () => void;

export const watchDelay = (store: Store<EngineStoreState>): StopWatching => {
  let watching = true;
  store.update((state) => {
    state.delayWatchCount += 1;
  });
  return () => {
    if (!watching) {
      return;
    }
    watching = false;
    store.update((state) => {
      state.delayWatchCount -= 1;
    });
  };
};

export const recheckDelay = async (
  store: Store<EngineStoreState>,
): Promise<void> => {
  const found = Promise.withResolvers<void>();
  const unsubscribe = store.subscribe(
    (state) => state.latencySource,
    (source) => {
      if (source !== 'estimated') {
        found.resolve();
      }
    },
  );
  const stopWatching = watchDelay(store);
  await waitWithTimeout(found.promise, recheckLimitMs);
  stopWatching();
  unsubscribe();
};
