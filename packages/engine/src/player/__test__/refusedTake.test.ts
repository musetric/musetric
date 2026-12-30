import { expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createRefusedTake } from '../refusedTake.js';

const open = () => {
  const store = createStore(initialEngineState);
  const stop = vi.fn(async () => Promise.resolve());
  const finishRecording = vi.fn(async () => Promise.resolve());
  const refuse = createRefusedTake({
    store,
    getPlayer: () => ({ stop, finishRecording }),
  });
  return { store, stop, finishRecording, refuse };
};

it.each(['output', 'microphone'] as const)(
  'does not tell a second time of a take that its route has stopped: %s',
  (reason) => {
    const stage = open();
    stage.store.update((state) => {
      state.routeStop = { device: 'output', run: 'take', sung: 'kept' };
    });
    stage.refuse(reason, true);
    expect(stage.store.get().takeRefusal).toBeUndefined();
    expect(stage.stop).not.toHaveBeenCalled();
    expect(stage.finishRecording).not.toHaveBeenCalled();
  },
);

it('stops the song with a microphone that failed, and only the take otherwise', () => {
  const stage = open();
  stage.refuse('microphone', true);
  expect(stage.store.get().takeRefusal).toBe('microphone');
  expect(stage.stop).toHaveBeenCalledTimes(1);
  stage.refuse('failed', true);
  expect(stage.finishRecording).toHaveBeenCalledTimes(1);
  stage.refuse('failed', false);
  expect(stage.finishRecording).toHaveBeenCalledTimes(1);
});
