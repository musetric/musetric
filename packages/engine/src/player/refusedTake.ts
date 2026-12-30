import { type Store } from '../common/store.js';
import { type TakeRefusal } from '../project/protocol.cross.js';
import { hasJustStopped } from '../route/table.js';
import { type EngineState } from '../state.js';
import { type EnginePlayer } from './index.js';

export type RefusedTakeOptions = {
  store: Store<EngineState>;
  getPlayer: () => Pick<
    EnginePlayer,
    'stop' | 'finishRecording' | 'isTakeStoppedByRoute'
  >;
};

export const createRefusedTake =
  (options: RefusedTakeOptions) =>
  (reason: TakeRefusal, streaming: boolean): void => {
    const { store, getPlayer } = options;
    const lostDevice = reason === 'output' || reason === 'microphone';
    const told =
      hasJustStopped(store.get()) || getPlayer().isTakeStoppedByRoute();
    if (lostDevice && told) {
      return;
    }
    store.update((state) => {
      state.takeRefusal = reason;
    });
    if (!streaming) {
      return;
    }
    if (reason === 'microphone') {
      void getPlayer().stop();
    } else {
      void getPlayer().finishRecording();
    }
  };
