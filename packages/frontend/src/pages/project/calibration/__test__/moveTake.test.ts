import { createControlledPromise } from '@musetric/utils';
import { beforeEach, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../store.js';
import { moveTake } from '../moveTake.js';

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

const ask = () => {
  const outcome = createControlledPromise<object>();
  const changeTake = vi.fn(async () => outcome.promise);
  holder.engine = { project: { changeTake } };
  const moved = moveTake({
    projectId: 1,
    takeId: 'take',
    laterSeconds: 0.1,
    toFrames: -4800,
  });
  return { changeTake, moved, answer: outcome.resolve };
};

beforeEach(() => {
  useProjectStore.setState({ visitedProjectId: 1, movedTake: undefined });
});

it('remembers where the moved take lay', async () => {
  const { changeTake, moved, answer } = ask();
  answer({ status: 'changed', before: { movedFrames: 240 } });

  expect(await moved).toBe(true);
  expect(changeTake).toHaveBeenCalledWith(1, 'take', { movedFrames: -4800 });
  expect(useProjectStore.getState().movedTake).toEqual({
    projectId: 1,
    takeId: 'take',
    laterSeconds: 0.1,
    movedFrames: 240,
  });
});

it('says nothing of the move in another song', async () => {
  const { moved, answer } = ask();
  useProjectStore.setState({ visitedProjectId: 2 });
  answer({ status: 'changed', before: { movedFrames: 0 } });

  expect(await moved).toBe(true);
  expect(useProjectStore.getState().movedTake).toBeUndefined();
});

it('tells that the take was not moved', async () => {
  const { moved, answer } = ask();
  answer({ status: 'failed' });

  expect(await moved).toBe(false);
  expect(useProjectStore.getState().movedTake).toBeUndefined();
});
