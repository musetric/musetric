import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngineOutputClock } from '../outputClock.js';
import {
  createFakeContext,
  expectHeard,
  heardDelay,
} from './fakeOutputContext.js';

const pageFrameMs = 16;
const quantum = 480 / 48000;

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
      'performance',
    ],
  });
  vi.advanceTimersByTime(1000);
});

afterEach(() => {
  vi.useRealTimers();
});

const openClock = () => {
  const fakeContext = createFakeContext(quantum);
  const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
  vi.advanceTimersByTime(3000);
  const draw = (ms: number) => {
    const stands: (number | undefined)[] = [];
    for (let passedMs = 0; passedMs < ms; passedMs += pageFrameMs) {
      vi.advanceTimersByTime(pageFrameMs);
      stands.push(clock.readStand());
    }
    return stands;
  };
  return { fakeContext, clock, draw };
};

describe('the output clock while the output stands', () => {
  it('tells no stand while the output renders', () => {
    const { draw } = openClock();
    expect(draw(5000).filter((at) => at !== undefined)).toEqual([]);
  });

  it.each([110, 200, 400, 900])(
    'tells where the output stands for %i ms, and the new offset within a frame of its end',
    (standMs) => {
      const { fakeContext, clock, draw } = openClock();
      draw(500);
      const offset = clock.read()?.clockOffset;
      fakeContext.stand();
      const standsAt = fakeContext.context.currentTime;

      const stands = draw(standMs);
      const heardOutMs = heardDelay * 1000 + 2 * pageFrameMs;
      expect(
        stands
          .slice(Math.ceil(heardOutMs / pageFrameMs))
          .every((at) => at === standsAt),
      ).toBe(true);
      expect(clock.read()?.clockOffset).toBeCloseTo(offset ?? 0, 2);

      fakeContext.move();
      expect(draw(2 * pageFrameMs).at(-1)).toBeUndefined();
      expectHeard(fakeContext, clock.read(), heardDelay);
    },
  );

  it('ends the stand without a timestamp when the output tells none', () => {
    const { fakeContext, draw } = openClock();
    fakeContext.stand();
    draw(200);
    fakeContext.setReporting(false);
    fakeContext.move();
    expect(draw(100).at(-1)).toBeDefined();
    expect(draw(200).at(-1)).toBeUndefined();
  });

  it('tells no stand of the context before', () => {
    const { fakeContext, clock, draw } = openClock();
    fakeContext.stand();
    draw(200);
    expect(clock.readStand()).toBeDefined();
    clock.attach(createFakeContext().context);
    expect(draw(200).filter((at) => at !== undefined)).toEqual([]);
  });
});
