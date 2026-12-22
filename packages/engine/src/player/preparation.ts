import { watchRoute } from '../common/routeWatch.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

export type TakePreparation = {
  watchLevel: () => void;
  unwatch: () => void;
};

export const watchTakePreparation = (
  store: Store<EngineState>,
  changed: () => void,
): TakePreparation => {
  const subscriptions = [
    store.subscribe((state) => state.microphoneDeviceId, changed),
    store.subscribe((state) => state.audioOutputDeviceId, changed),
    watchRoute(store, changed),
  ];
  return {
    watchLevel: () => {
      subscriptions.push(
        store.subscribe((state) => state.voiceLevel.gainDb, changed),
      );
    },
    unwatch: () => {
      subscriptions.forEach((unsubscribe) => {
        unsubscribe();
      });
    },
  };
};
