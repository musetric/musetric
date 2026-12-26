import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createPressRow } from '../pressRow.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const pressAfter = (pausesMs: number[]) => {
  const onFull = vi.fn();
  const press = createPressRow(onFull);
  for (const pauseMs of pausesMs) {
    vi.advanceTimersByTime(pauseMs);
    press();
  }
  return onFull;
};

it('answers to every fifth press in a row', () => {
  expect(pressAfter([0, 200, 200, 200])).not.toHaveBeenCalled();
  expect(pressAfter([0, 200, 200, 200, 1000])).toHaveBeenCalledOnce();
  expect(
    pressAfter(Array.from({ length: 9 }, () => 200)),
  ).toHaveBeenCalledOnce();
  expect(
    pressAfter(Array.from({ length: 10 }, () => 200)),
  ).toHaveBeenCalledTimes(2);
});

it('counts anew after a pause', () => {
  expect(pressAfter([0, 200, 200, 200, 1001])).not.toHaveBeenCalled();
  expect(
    pressAfter([0, 200, 200, 1001, 200, 200, 200, 200]),
  ).toHaveBeenCalledOnce();
});
