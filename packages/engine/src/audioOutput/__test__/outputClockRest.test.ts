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

describe('engine output clock through a rest', () => {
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

  it('keeps the delay of an output that changed in the pause without an event, read before the suspend, though its timestamps stand after the resume', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(3000);
    fakeContext.report((currentTime) => currentTime - 0.25);
    await vi.advanceTimersByTimeAsync(27000);
    expectHeard(fakeContext, clock.read(), 0.25);
    await vi.advanceTimersByTimeAsync(suspendMs);
    expect(fakeContext.context.state).toBe('suspended');

    fakeContext.report((currentTime) => currentTime);
    await vi.advanceTimersByTimeAsync(15000);
    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    await vi.advanceTimersByTimeAsync(3000);
    expectHeard(fakeContext, clock.read(), 0.25);
  });

  it('does not suspend the output when a Play comes during the reading before the rest, and the Play does not wait for it', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(29000 + 20);
    clock.setActive(true);
    let woken = false;
    void clock.wake().then(() => {
      woken = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(woken).toBe(true);

    await vi.advanceTimersByTimeAsync(2000);
    expect(fakeContext.context.state).toBe('running');
    expect(clock.rests()).toBe(false);
    expectHeard(fakeContext, clock.read(), heardDelay);
  });

  it('changes nothing it publishes when the reading before the rest finds the same output, also when currentTime moves by render quanta', async () => {
    const quantum = 1024 / 48000;
    for (let phase = 0; phase < 8; phase += 1) {
      const fakeContext = createFakeContext(quantum);
      const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
      await vi.advanceTimersByTimeAsync(
        3000 + Math.round((phase * quantum * 1000) / 8),
      );
      const before = clock.read();
      clock.setActive(false);
      await vi.advanceTimersByTimeAsync(30000 + suspendMs);
      expect(fakeContext.context.state).toBe('suspended');
      expect(clock.read()).toBe(before);

      fakeContext.report((renderedTime) => renderedTime - heardDelay + 0.035);
      clock.setActive(true);
      const waking = clock.wake();
      await vi.advanceTimersByTimeAsync(resumeMs);
      await waking;
      await vi.advanceTimersByTimeAsync(1000);
      for (let step = 0; step < 10; step += 1) {
        await vi.advanceTimersByTimeAsync(500);
        expect(clock.read()?.renderAhead).toBe(before?.renderAhead);
        expect(
          Math.abs(
            (clock.read()?.clockOffset ?? 0) -
              fakeContext.heardClockOffset(heardDelay),
          ),
        ).toBeLessThan(0.003);
      }
    }
  });

  it('keeps the delay it holds through a second rest while the timestamp stays 35 ms short', async () => {
    const fakeContext = createFakeContext();
    fakeContext.report((currentTime) => currentTime - 0.2);
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    const playAfterRestOf = async () => {
      clock.setActive(false);
      await vi.advanceTimersByTimeAsync(30000 + suspendMs);
      expect(fakeContext.context.state).toBe('suspended');
      fakeContext.report((currentTime) => currentTime - 0.165);
      clock.setActive(true);
      const waking = clock.wake();
      await vi.advanceTimersByTimeAsync(resumeMs);
      await waking;
      await vi.advanceTimersByTimeAsync(3000);
      expectHeard(fakeContext, clock.read(), 0.2);
    };
    await vi.advanceTimersByTimeAsync(3000);
    await playAfterRestOf();
    await playAfterRestOf();
  });

  it('keeps the heard position within 3 ms through a rest when currentTime jumps in the pause and something reads the clock only now and then', async () => {
    const renderQuantum = 128 / 48000;
    for (const readEveryMs of [1000, 2000, 5000]) {
      const fakeContext = createFakeContext(512 / 48000);
      fakeContext.report((currentTime) => currentTime - renderQuantum);
      const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
      await vi.advanceTimersByTimeAsync(3000);
      clock.setActive(false);
      const reading = setInterval(() => {
        void clock.whenSettled();
      }, readEveryMs);
      await vi.advanceTimersByTimeAsync(4200);
      fakeContext.lose(0.14);
      await vi.advanceTimersByTimeAsync(4000);
      fakeContext.lose(0.044);
      await vi.advanceTimersByTimeAsync(21800 + suspendMs);
      clearInterval(reading);
      expect(fakeContext.context.state).toBe('suspended');

      fakeContext.report((currentTime) => currentTime);
      await vi.advanceTimersByTimeAsync(15000);
      clock.setActive(true);
      const waking = clock.wake();
      await vi.advanceTimersByTimeAsync(resumeMs);
      await waking;
      await vi.advanceTimersByTimeAsync(1000);
      expect(
        Math.abs(
          (clock.read()?.clockOffset ?? 0) -
            fakeContext.heardClockOffset(renderQuantum),
        ),
      ).toBeLessThan(0.003);
    }
  });

  it('reads the output afresh before a rest that follows minutes of a microphone, whose clock went 30 ms off the page meanwhile', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    const release = clock.keepRunning();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    fakeContext.lose(0.03);
    release();
    await vi.advanceTimersByTimeAsync(30000 - 100);
    expectHeard(fakeContext, clock.read(), heardDelay);
    await vi.advanceTimersByTimeAsync(100 + suspendMs);
    expect(fakeContext.context.state).toBe('suspended');

    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    await vi.advanceTimersByTimeAsync(1000);
    expectHeard(fakeContext, clock.read(), heardDelay);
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

  it('settles as soon as the output renders after a rest on the same output, so a take after it does not wait a second', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000 + suspendMs);
    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    expect(await settlesWithin(clock, 30)).toBe(true);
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

describe('engine output clock by the render quantum through a rest', () => {
  it('reads no timestamp before the rest, so it publishes nothing through it when currentTime moves by 85 ms', async () => {
    const quantum = 4096 / 48_000;
    for (let phase = 0; phase < 8; phase += 1) {
      const fakeContext = createFakeContext(quantum);
      const clock = createEngineOutputClock(fakeContext.context, 'quantum');
      await vi.advanceTimersByTimeAsync(
        3000 + Math.round((phase * quantum * 1000) / 8),
      );
      const before = clock.read();
      clock.setActive(false);
      await vi.advanceTimersByTimeAsync(30000 + suspendMs);

      expect(fakeContext.context.state).toBe('suspended');
      expect(clock.read()).toBe(before);
    }
  });

  it('settles as soon as the output renders after a rest on the same output, whatever its timestamp says', async () => {
    const fakeContext = createFakeContext();
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    await vi.advanceTimersByTimeAsync(3000);
    clock.setActive(false);
    await vi.advanceTimersByTimeAsync(30000 + suspendMs);
    expect(fakeContext.context.state).toBe('suspended');
    clock.setActive(true);
    const waking = clock.wake();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await waking;
    let settled = false;
    void clock.whenSettled().then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(30);

    expect(settled).toBe(true);
    expectHeard(fakeContext, clock.read(), 128 / 48_000);
  });
});
