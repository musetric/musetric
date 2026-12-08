import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngineOutputClock } from '../outputClock.js';
import { createFakeContext, expectHeard } from './fakeOutputContext.js';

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

describe('engine output clock by the output latency', () => {
  const baseLatency = 0.02;
  const speakers = 0.0158;
  const headphones = 0.002;

  const createWebKitContext = () => {
    const fakeContext = createFakeContext();
    fakeContext.report((renderedTime) => renderedTime - 0.001);
    fakeContext.setOutputLatency(speakers);
    return fakeContext;
  };

  it('hears the output by its latency, not by the timestamp', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), speakers + baseLatency);
  });

  it('follows a change of the output within a second with no event', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(3000);

    fakeContext.setOutputLatency(headphones);
    vi.advanceTimersByTime(1000);
    expectHeard(fakeContext, clock.read(), headphones + baseLatency);

    fakeContext.setOutputLatency(speakers);
    vi.advanceTimersByTime(1000);
    expectHeard(fakeContext, clock.read(), speakers + baseLatency);
  });

  it('reads nothing before the output tells its latency', () => {
    const fakeContext = createWebKitContext();
    fakeContext.setOutputLatency(0);
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(500);
    expect(clock.read()).toBeUndefined();

    fakeContext.setOutputLatency(speakers);
    vi.advanceTimersByTime(1000);
    expectHeard(fakeContext, clock.read(), speakers + baseLatency);
  });

  it('takes the base latency of an output that never tells its latency once a second ran', () => {
    const fakeContext = createWebKitContext();
    fakeContext.setOutputLatency(0);
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(900);
    expect(clock.read()).toBeUndefined();

    vi.advanceTimersByTime(300);
    expectHeard(fakeContext, clock.read(), baseLatency);
  });

  it('reads an output that tells no latency after a resume by the delay it read before', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.setOutputLatency(0);
    fakeContext.resume();
    vi.advanceTimersByTime(500);

    expectHeard(fakeContext, clock.read(), speakers + baseLatency);
  });

  it('takes the new output after a suspend and a resume, as the wake of a stalled output does', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.setOutputLatency(headphones);
    fakeContext.resume();
    vi.advanceTimersByTime(1000);

    expectHeard(fakeContext, clock.read(), headphones + baseLatency);
  });

  it('follows a jump of currentTime within 150 ms', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(3000);
    fakeContext.lose(0.14);
    vi.advanceTimersByTime(150);

    expectHeard(fakeContext, clock.read(), speakers + baseLatency);
  });

  it('keeps its offset within 30 ms when currentTime moves by 85 ms', () => {
    const quantum = 4096 / 48000;
    const fakeContext = createFakeContext(quantum);
    fakeContext.setOutputLatency(speakers);
    const clock = createEngineOutputClock(fakeContext.context, 'latency');
    vi.advanceTimersByTime(10000);
    const shifts: number[] = [];
    for (let step = 0; step < 40; step += 1) {
      vi.advanceTimersByTime(500);
      shifts.push(
        (clock.read()?.clockOffset ?? 0) -
          fakeContext.heardClockOffset(speakers + baseLatency),
      );
    }

    expect(Math.max(...shifts) - Math.min(...shifts)).toBeLessThan(0.03);
  });

  it('keeps reading the timestamp of the same output by the timestamp', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), 0.001);
  });
});
