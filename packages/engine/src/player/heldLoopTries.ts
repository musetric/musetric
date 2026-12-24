import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type AudioThreadInput } from './input.js';

const readSettledTries = (state: EngineStoreState) =>
  state.loopTryPhase === undefined ? state.loopTries : undefined;

export type HeldLoopTries = {
  follow: (input: AudioThreadInput | undefined) => void;
};

export const createHeldLoopTries = (
  store: Store<EngineStoreState>,
): HeldLoopTries => {
  let followed: AudioThreadInput | undefined = undefined;

  const tell = () => {
    const state = store.get();
    const tries = readSettledTries(state);
    if (tries) {
      followed?.keepLoopTries?.(
        [...(state.songAside?.loopTries ?? []), ...tries].map(
          (loopTry) => loopTry.id,
        ),
      );
    }
  };

  store.subscribe(readSettledTries, tell);

  return {
    follow: (input) => {
      followed = input;
      tell();
    },
  };
};
