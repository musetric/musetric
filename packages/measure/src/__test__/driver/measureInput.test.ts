import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { playInput } from '../measureInput.js';

const answerMs = 100;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it('moves and lets go on time on a page that answers late', async () => {
  const sent: string[] = [];
  const from = Date.now();
  const send = (type: string) => async (points: { x: number }[]) => {
    sent.push(`${type} ${points[0].x} at ${Date.now() - from}`);
    return new Promise((resolve) => {
      setTimeout(resolve, answerMs);
    });
  };
  const nothing = () => undefined;
  const playing = playInput(
    {
      kind: 'drag',
      fingers: [{ from: { x: 0, y: 0 }, to: { x: 64, y: 0 } }],
      stillMs: 0,
      durationMs: 64,
      stayMs: 0,
    },
    {
      pointer: () => ({
        down: send('down'),
        move: send('move'),
        up: send('up'),
      }),
      wheel: nothing,
      key: nothing,
      keyUp: nothing,
    },
  );
  await vi.runAllTimersAsync();
  await playing;
  expect(sent).toEqual([
    'down 0 at 0',
    'move 16 at 116',
    'move 32 at 132',
    'move 48 at 148',
    'move 64 at 164',
    'up 64 at 164',
  ]);
});
