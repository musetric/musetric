import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';
import { type AudioThreadInput } from './input.js';

const readSettledTries = (state: EngineState) =>
  state.loopTryPhase === undefined ? state.loopTries : undefined;

export type HeldLoopTries = {
  follow: (input: AudioThreadInput | undefined) => void;
};

export const createHeldLoopTries = (
  store: Store<EngineState>,
): HeldLoopTries => {
  let followed: AudioThreadInput | undefined = undefined;

  const tell = () => {
    const tries = readSettledTries(store.get());
    if (tries) {
      followed?.keepLoopTries?.(tries.map((loopTry) => loopTry.id));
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
