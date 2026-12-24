import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { watchDelay } from './delayWatch.js';

export const delayStandMs = 3000;

export type DelayDoubt = {
  begin: (onStood: () => void) => void;
  end: () => void;
};

export const createDelayDoubt = (
  store: Store<EngineStoreState>,
): DelayDoubt => {
  let stop: (() => void) | undefined = undefined;

  const end = () => {
    stop?.();
    stop = undefined;
  };

  return {
    begin: (onStood) => {
      if (stop) {
        return;
      }
      const stopWatching = watchDelay(store);
      const timer = setTimeout(() => {
        end();
        onStood();
      }, delayStandMs);
      stop = () => {
        clearTimeout(timer);
        stopWatching();
      };
    },
    end,
  };
};
