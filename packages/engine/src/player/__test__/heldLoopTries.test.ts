import { describe, expect, it } from 'vitest';
import { createStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type LoopTry } from '../../state.js';
import { createHeldLoopTries } from '../heldLoopTries.js';

const listed = (id: string): LoopTry => ({
  id,
  number: 1,
  startFrame: 0,
  frameCount: 1,
  tempoRatio: 1,
});

const createStage = () => {
  const store = createStore<EngineStoreState>(initialEngineState);
  const kept: string[][] = [];
  const followed = createHeldLoopTries(store);
  followed.follow({
    connect: () => ({
      ready: Promise.resolve(),
      setGain: () => undefined,
      disconnect: () => undefined,
    }),
    startTake: async () => Promise.reject(new Error('no take')),
    keepLoopTries: (tryIds) => {
      kept.push(tryIds);
    },
  });
  return { store, kept, followed };
};

describe('the tries the audio thread holds', () => {
  it('are left alone while a try is sung, until it is settled', () => {
    const { store, kept } = createStage();
    store.update((state) => {
      state.loopTries = [listed('first')];
      state.loopTryPhase = 'armed';
    });
    store.update((state) => {
      state.loopTries = [];
    });
    expect(kept).toEqual([[]]);
    store.update((state) => {
      state.loopTryPhase = undefined;
      state.loopTries = [listed('second')];
    });
    expect(kept).toEqual([[], ['second']]);
  });

  it('stay while they are set aside', () => {
    const { store, kept } = createStage();
    store.update((state) => {
      state.loopTries = [listed('first')];
    });
    store.update((state) => {
      const { loopTries } = state;
      state.songAside = { rangeRepeat: 'cycle', loopTries, frameIndex: 0 };
      state.loopTries = [];
    });
    store.update((state) => {
      state.loopTries = [listed('piece')];
    });
    expect(kept).toEqual([[], ['first'], ['first'], ['first', 'piece']]);
  });

  it('are let go when a try ends that is not kept', () => {
    const { store, kept } = createStage();
    for (const phase of ['armed', undefined] as const) {
      store.update((state) => {
        state.loopTryPhase = phase;
      });
    }
    expect(kept).toEqual([[], []]);
  });
});
