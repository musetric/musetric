import { expect, it } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { createHeardTakes } from '../heardTakes.js';

it('keeps the shift of the last take while a piece is sung for the microphone', () => {
  const store = createStore<EngineStoreState>(initialEngineState);
  const heardTakes = createHeardTakes(store);
  heardTakes.expect('take');
  heardTakes.hear({ takeId: 'take', runs: [], lateSeconds: 0.2 });
  store.update((state) => {
    state.songAside = { rangeRepeat: 'cycle', loopTries: [], frameIndex: 0 };
  });
  heardTakes.expect('piece');
  heardTakes.hear({ takeId: 'piece', runs: [], lateSeconds: 0.1 });
  expect(store.get().heardTake?.takeId).toBe('piece');
  expect(store.get().takeShift).toEqual({ takeId: 'take', lateSeconds: 0.2 });
});
