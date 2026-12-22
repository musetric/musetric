import { afterEach, expect, it, vi } from 'vitest';
import { createRetryWake } from '../retryWake.worker.js';

afterEach(() => vi.useRealTimers());

it('wakes the stopped renderer once at the retry deadline and cancels on play', () => {
  vi.useFakeTimers();
  let playing = false;
  const render = vi.fn();
  const wake = createRetryWake({
    playing: () => playing,
    nextRetryAt: () => 2000,
    render,
  });
  wake.schedule();
  vi.advanceTimersByTime(1999);
  expect(render).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(render).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(2000);
  expect(render).toHaveBeenCalledOnce();
  wake.schedule();
  playing = true;
  wake.cancel();
  vi.runAllTimers();
  expect(render).toHaveBeenCalledOnce();
});
