import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchClockLoss } from '../clockLoss.js';

const quantumMs = 128 / 48;

const createClock = (stands: readonly { atMs: number; lostMs: number }[]) => {
  const startedMs = performance.now();
  return () => {
    const passedMs = performance.now() - startedMs;
    const lostMs = stands
      .filter((stand) => stand.atMs <= passedMs)
      .reduce((sum, stand) => sum + stand.lostMs, 0);
    return (Math.floor((passedMs - lostMs) / quantumMs) * quantumMs) / 1000;
  };
};

const runFor = async (
  ms: number,
  stands: readonly { atMs: number; lostMs: number }[],
) => {
  const clock = watchClockLoss(createClock(stands));
  await vi.advanceTimersByTimeAsync(ms);
  const lost = clock.isLost();
  clock.stop();
  return lost;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it('tells a clock that stood during the run from one that went on', async () => {
  expect(await runFor(5000, [])).toBe(false);
  expect(await runFor(5000, [{ atMs: 1200, lostMs: 2.6 }])).toBe(false);
  expect(await runFor(5000, [{ atMs: 1200, lostMs: 5.3 }])).toBe(true);
  expect(await runFor(5000, [{ atMs: 1200, lostMs: 45 }])).toBe(true);
});

it('adds up stands that are short alone', async () => {
  const stands = [1000, 2000, 3000].map((atMs) => ({ atMs, lostMs: 2.6 }));
  expect(await runFor(5000, stands)).toBe(true);
});
