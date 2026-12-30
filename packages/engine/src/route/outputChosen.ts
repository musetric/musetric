import { type ReadonlyStore } from '../common/store.js';
import { type EngineState } from '../state.js';

export const whenOutputChosen = async (
  store: ReadonlyStore<EngineState>,
  cancelled: Promise<void>,
): Promise<void> => {
  if (!store.get().audioOutputChoice) {
    return;
  }
  const chosen = Promise.withResolvers<void>();
  const unwatch = store.subscribe(
    (state) => state.audioOutputChoice,
    (choice) => {
      if (!choice) {
        chosen.resolve();
      }
    },
  );
  await Promise.race([chosen.promise, cancelled]);
  unwatch();
};
