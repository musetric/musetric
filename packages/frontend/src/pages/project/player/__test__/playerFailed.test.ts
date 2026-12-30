import { type RouteStop } from '@musetric/engine';
import { expect, it, vi } from 'vitest';
import { isPlayerFailed } from '../usePlayerFailedNotice.js';

vi.mock('../../../../engine/engine.js', () => ({ engine: {} }));

const transport = {
  playing: false,
  recording: false,
  busy: false,
  buffering: false,
};
const statuses = { player: 'success' } as const;
const take: RouteStop = { device: 'output', run: 'take', sung: 'kept' };

it.each([
  { when: 'no device changed', routeStop: undefined, failed: true },
  { when: 'the change stopped a take', routeStop: take, failed: false },
  {
    when: 'a song was played after that take',
    routeStop: { ...take, past: true },
    failed: true,
  },
])('tells of an output that closed when $when: $failed', (row) => {
  const { routeStop, failed } = row;
  const state = { statuses, transport, outputClosed: true, routeStop };
  expect(isPlayerFailed(state)).toBe(failed);
});
