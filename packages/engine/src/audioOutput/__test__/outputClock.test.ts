import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngineOutputClock } from '../outputClock.js';
import {
  createFakeContext,
  expectHeard,
  heardDelay,
  resumeMs,
  suspendMs,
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

  it('keeps the heard position within 2 ms once its window refills when currentTime moves by render quanta', () => {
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
      ).toBeLessThan(0.002);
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

  it('suspends the output 30 s after it is no longer needed, and a Play resumes it with the heard time', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000 + suspendMs);
    expect(fakeContext.context.state).toBe('suspended');
    expect(clock.rests()).toBe(true);

    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    expect(fakeContext.context.state).toBe('running');
    expect(clock.rests()).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('keeps the heard time when a Play comes while the output goes to rest', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000);
    expect(fakeContext.context.state).toBe('running');
    expect(clock.rests()).toBe(true);

    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(suspendMs + resumeMs);
    await waking;
    expect(fakeContext.context.state).toBe('running');
    await vi.advanceTimersByTimeAsync(100);
    expectHeard(fakeContext, clock.read(), heardDelay);
    await vi.advanceTimersByTimeAsync(3000);
    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('keeps the delay through an output that stands after the resume while its timestamp comes 35 ms short', async () => {
    const fakeContext = createFakeContext();
    fakeContext.report((currentTime) => currentTime - 0.2);
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000 + suspendMs);
    fakeContext.report((currentTime) => currentTime - 0.165);
    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    fakeContext.stand();
    await vi.advanceTimersByTimeAsync(700);
    fakeContext.move();
    await vi.advanceTimersByTimeAsync(20000);
    expectHeard(fakeContext, clock.read(), 0.2);
  });

  const playAfterRest = async (
    change: (
      fakeContext: ReturnType<typeof createFakeContext>,
      clock: ReturnType<typeof createEngineOutputClock>,
    ) => void,
  ) => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000 + suspendMs);
    fakeContext.report((currentTime) => currentTime - 0.25);
    change(fakeContext, clock);
    await vi.advanceTimersByTimeAsync(2000);
    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    return { fakeContext, clock };
  };

  it('follows an output chosen during the rest', async () => {
    const { fakeContext, clock } = await playAfterRest((target) => {
      target.changeSink();
    });
    await vi.advanceTimersByTimeAsync(1000);
    expectHeard(fakeContext, clock.read(), 0.25);
  });

  it('follows an output the device list changes to during the rest', async () => {
    const { fakeContext, clock } = await playAfterRest((_target, rested) => {
      rested.changeOutput();
    });
    await vi.advanceTimersByTimeAsync(1000);
    expectHeard(fakeContext, clock.read(), 0.25);
  });

  it('follows an output that changes unannounced during the rest once its timestamps stand 50 ms away for 3 s', async () => {
    const { fakeContext, clock } = await playAfterRest(() => undefined);
    await vi.advanceTimersByTimeAsync(2500);
    expectHeard(fakeContext, clock.read(), heardDelay);
    await vi.advanceTimersByTimeAsync(1500);
    expectHeard(fakeContext, clock.read(), 0.25);
  });

  const settlesWithin = async (
    clock: ReturnType<typeof createEngineOutputClock>,
    ms: number,
  ) => {
    let settled = false;
    void clock.whenSettled().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(ms);
    return settled;
  };

  it('settles at once after a rest on the same output, so a take after it does not wait a second', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context);
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000 + suspendMs);
    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    expect(await settlesWithin(clock, 0)).toBe(true);
    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('waits a second to settle after the output changed during the rest', async () => {
    const { clock } = await playAfterRest((target) => {
      target.changeSink();
    });
    expect(await settlesWithin(clock, 900)).toBe(false);
    expect(await settlesWithin(clock, 200)).toBe(true);
  });
});
