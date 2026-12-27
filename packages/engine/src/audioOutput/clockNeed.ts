import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineOutputClock } from './outputClock.js';

export const isClockNeeded = (state: EngineStoreState) =>
  state.session !== 'idle' ||
  state.take !== 'none' ||
  state.calibrating ||
  state.clickRound !== undefined ||
  state.delayWatchCount > 0;

export const followClockNeed = (
  store: Store<EngineStoreState>,
  outputClock: Pick<EngineOutputClock, 'setActive'>,
): void => {
  outputClock.setActive(isClockNeeded(store.get()));
  store.subscribe(isClockNeeded, outputClock.setActive);
};
