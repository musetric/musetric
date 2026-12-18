import { describe, expect, it } from 'vitest';
import { createOpeningWatch } from '../openingSettle.js';

const pollMs = 20;

type Stall = { startMs: number; lengthMs: number };

const readyAt = (stalls: Stall[], runningFromMs = 0) => {
  const watch = createOpeningWatch(0);
  let contextTime = 0;
  for (let nowMs = 0; nowMs <= 10_000; nowMs += pollMs) {
    const running = nowMs >= runningFromMs;
    const stalled = stalls.some(
      (stall) =>
        nowMs >= stall.startMs && nowMs < stall.startMs + stall.lengthMs,
    );
    if (running && !stalled) {
      contextTime += pollMs / 1000;
    }
    if (watch({ nowMs, contextTime, running })) {
      return nowMs;
    }
  }
  return undefined;
};

const creation = [
  { startMs: 530, lengthMs: 296 },
  { startMs: 1015, lengthMs: 329 },
];
const drop = [
  { startMs: 4563, lengthMs: 352 },
  { startMs: 5091, lengthMs: 268 },
];
const toneCleanMs = 6208;

describe('a fresh opening of the microphone in WebKit', () => {
  it('is ready only after the output stood at the drop of the voice processor', () => {
    const ready = readyAt([...creation, ...drop]);

    expect(ready).toBeGreaterThanOrEqual(toneCleanMs);
    expect(ready).toBeLessThan(toneCleanMs + 500);
  });

  it('is ready at the limit when the output stood only at the creation', () => {
    expect(readyAt(creation)).toBe(8000);
  });

  it('waits for the drop when the output began to run after the creation', () => {
    expect(readyAt(drop, 2000)).toBeGreaterThanOrEqual(toneCleanMs);
  });
});
