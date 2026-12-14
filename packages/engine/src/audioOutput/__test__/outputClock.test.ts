import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngineOutputClock } from '../outputClock.js';
import {
  createFakeContext,
  expectHeard,
  heardDelay,
} from './fakeOutputContext.js';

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

describe('engine output clock', () => {
  it('rests with the delay the output tells after its start, not with the first one', () => {
    const fakeContext = createFakeContext();
    fakeContext.suspend();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    clock.setActive(false);
    fakeContext.setReporting(false);
    fakeContext.resume();
    vi.advanceTimersByTime(300);
    fakeContext.setReporting(true);
    vi.advanceTimersByTime(5000);

    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('keeps the delay from before a suspend while the timestamp after the resume is short', () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    expectHeard(fakeContext, clock.read(), heardDelay);

    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.report((currentTime) => currentTime - heardDelay + 0.035);
    fakeContext.resume();
    vi.advanceTimersByTime(20000);

    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('follows the timestamp again once it agrees with the delay it keeps', () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    const resumedAtMs = performance.now();
    fakeContext.report((currentTime, nowMs) =>
      Math.min((2 * (nowMs - resumedAtMs)) / 1000, currentTime - heardDelay),
    );
    fakeContext.resume();
    vi.advanceTimersByTime(3000);
    expectHeard(fakeContext, clock.read(), heardDelay);

    vi.advanceTimersByTime(20000);
    expectHeard(fakeContext, clock.read(), heardDelay);

    fakeContext.report((currentTime) => currentTime - 0.2);
    vi.advanceTimersByTime(3000);
    expectHeard(fakeContext, clock.read(), 0.2);
  });

  it('keeps the delay when the timestamp after the resume comes near it only for a moment', () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    const resumedAtMs = performance.now();
    fakeContext.report(
      (currentTime, nowMs) =>
        currentTime - heardDelay - (nowMs - resumedAtMs < 500 ? 0.004 : 0.009),
    );
    fakeContext.resume();
    vi.advanceTimersByTime(20000);

    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('follows a resume whose timestamp is right', () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.resume();
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('follows a new output while it keeps the delay', () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.report((currentTime) => currentTime - heardDelay + 0.035);
    fakeContext.resume();
    vi.advanceTimersByTime(3000);
    expectHeard(fakeContext, clock.read(), heardDelay);

    fakeContext.report((currentTime) => currentTime - 0.25);
    fakeContext.changeSink();
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), 0.25);
  });

  it('keeps the heard position within 3 ms once its window refills when currentTime moves by render quanta', () => {
    const fakeContext = createFakeContext(1024 / 48000);
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    const before = clock.read();
    expect(before?.clockOffset).toBeCloseTo(
      fakeContext.heardClockOffset(heardDelay),
      3,
    );

    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.report((renderedTime) => renderedTime - heardDelay + 0.035);
    fakeContext.resume();
    vi.advanceTimersByTime(1000);

    for (let step = 0; step < 40; step += 1) {
      vi.advanceTimersByTime(500);
      const reading = clock.read();
      expect(reading?.renderAhead).toBe(before?.renderAhead);
      expect(
        Math.abs(
          (reading?.clockOffset ?? 0) -
            fakeContext.heardClockOffset(heardDelay),
        ),
      ).toBeLessThan(0.003);
    }
  });

  it('starts a Play after a rest within 5 ms of its offset when currentTime moves by render quanta', () => {
    const quantum = 1024 / 48000;
    for (let phase = 0; phase < 8; phase += 1) {
      const fakeContext = createFakeContext(quantum);
      fakeContext.report((renderedTime) => renderedTime + quantum);
      const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
      vi.advanceTimersByTime(3000 + Math.round((phase * quantum * 1000) / 8));
      for (const lost of [0, 0.005, 0.01, 0.015, 0.02, 0.03]) {
        clock.setActive(false);
        vi.advanceTimersByTime(20000);
        fakeContext.lose(lost);
        vi.advanceTimersByTime(9000);
        clock.setActive(true);
        vi.advanceTimersByTime(150);
        const atPlay = clock.read()?.clockOffset ?? 0;
        vi.advanceTimersByTime(3000);
        expect(
          Math.abs(atPlay - (clock.read()?.clockOffset ?? 0)),
        ).toBeLessThan(0.005);
      }
    }
  });

  it('reads the output within 20 ms of it moving again after it stood at a Play', () => {
    for (let stoodMs = 600; stoodMs < 700; stoodMs += 10) {
      const fakeContext = createFakeContext();
      const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
      vi.advanceTimersByTime(3000);
      clock.setActive(false);
      vi.advanceTimersByTime(25000);
      fakeContext.lose(1);
      clock.setActive(true);
      vi.advanceTimersByTime(5);
      fakeContext.stand();
      vi.advanceTimersByTime(stoodMs);
      fakeContext.move();
      vi.advanceTimersByTime(20);

      expect(clock.read()?.clockOffset).toBeCloseTo(
        fakeContext.heardClockOffset(heardDelay),
        3,
      );
    }
  });

  it('keeps the delay and the heard position while the output tells a delay that does not stand', () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    const { currentTime: jumpTime } = fakeContext.context;
    fakeContext.report((currentTime) => {
      const steps = Math.floor((currentTime - jumpTime) * 10) / 10;
      const told = Math.max(heardDelay, 16.3 - steps);
      return Math.max(jumpTime - 1.5, currentTime - told);
    });

    for (let passedMs = 0; passedMs < 20000; passedMs += 50) {
      vi.advanceTimersByTime(50);
      expectHeard(fakeContext, clock.read(), heardDelay);
    }
  });

  it('takes a delay far from the one before once it stands', () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);

    for (const delay of [2, heardDelay]) {
      fakeContext.report((currentTime) => currentTime - delay);
      vi.advanceTimersByTime(1500);
      expectHeard(fakeContext, clock.read(), delay);
    }
  });

  it('takes no first delay that is longer than any output has', () => {
    const fakeContext = createFakeContext();
    fakeContext.report((currentTime) => currentTime - 9);
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);
    expect(clock.read()).toBeUndefined();

    fakeContext.report((currentTime) => currentTime - heardDelay);
    vi.advanceTimersByTime(1500);
    expectHeard(fakeContext, clock.read(), heardDelay);
  });
});
