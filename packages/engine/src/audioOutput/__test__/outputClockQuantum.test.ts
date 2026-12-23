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

const quantum = 128 / 48_000;
const baseLatency = 0.02;
const speakers = 0.0158;
const headphones = 0.002;
const pageFrameMs = 1000 / 60;
const clockPhases = [0, 1, 2].flatMap((startMs) =>
  [0, 0.3, 0.7, 0.9].map((untoldMs) => [startMs, untoldMs]),
);

const createWebKitContext = (
  readHeardTime = (renderedTime: number) => renderedTime - 0.001,
) => {
  const fakeContext = createFakeContext();
  fakeContext.report(readHeardTime);
  fakeContext.setOutputLatency(speakers);
  return fakeContext;
};

describe('engine output clock by the render quantum', () => {
  it('hears the output one render quantum behind currentTime with its timestamp moving', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), quantum);
  });

  it('hears the output the same way with its timestamp standing at currentTime', () => {
    const fakeContext = createWebKitContext((renderedTime) => renderedTime);
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), quantum);
  });

  it('keeps the heard time when the output tells another latency, and reports that latency apart', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    vi.advanceTimersByTime(3000);
    expect(clock.read()?.reportedLatency).toBeCloseTo(
      speakers + baseLatency,
      6,
    );

    fakeContext.setOutputLatency(headphones);
    vi.advanceTimersByTime(1000);
    expectHeard(fakeContext, clock.read(), quantum);
    expect(clock.read()?.reportedLatency).toBeCloseTo(
      headphones + baseLatency,
      6,
    );
  });

  it('reports no latency before the output tells one, and keeps the last one through a zero', () => {
    const fakeContext = createWebKitContext();
    fakeContext.setOutputLatency(0);
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    vi.advanceTimersByTime(500);
    expectHeard(fakeContext, clock.read(), quantum);
    expect(clock.read()?.reportedLatency).toBeUndefined();

    fakeContext.setOutputLatency(speakers);
    vi.advanceTimersByTime(500);
    fakeContext.setOutputLatency(0);
    vi.advanceTimersByTime(500);
    expect(clock.read()?.reportedLatency).toBeCloseTo(
      speakers + baseLatency,
      6,
    );
  });

  it('hears by the quantum within 100 ms of a resume, with nothing held from before it', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.setOutputLatency(headphones);
    fakeContext.resume();
    vi.advanceTimersByTime(100);

    expectHeard(fakeContext, clock.read(), quantum);
  });

  it('follows a jump of currentTime by 140 ms back within 150 ms', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    vi.advanceTimersByTime(3000);
    fakeContext.lose(0.14);
    vi.advanceTimersByTime(150);

    expectHeard(fakeContext, clock.read(), quantum);
  });

  it('follows a jump of currentTime right after a resume within 150 ms', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    vi.advanceTimersByTime(3000);
    fakeContext.suspend();
    vi.advanceTimersByTime(4500);
    fakeContext.resume();
    vi.advanceTimersByTime(300);
    fakeContext.lose(0.14);
    vi.advanceTimersByTime(150);

    expectHeard(fakeContext, clock.read(), quantum);
  });

  it.each([60, 108, 400])(
    'stops at the last rendered frame for %i ms and follows the first new sound',
    (pauseMs) => {
      const fakeContext = createWebKitContext();
      const clock = createEngineOutputClock(fakeContext.context, 'quantum');
      vi.advanceTimersByTime(3000);
      vi.advanceTimersByTime(pauseMs);
      expect(clock.readStand()).toBeUndefined();
      const offset = clock.read()?.clockOffset;
      fakeContext.stand();
      const last = fakeContext.context.currentTime;
      for (let elapsed = 0; elapsed < pauseMs; elapsed += 16) {
        vi.advanceTimersByTime(Math.min(16, pauseMs - elapsed));
        expect(clock.readStand()).toBe(last);
        expect(clock.read()?.clockOffset).toBe(offset);
      }
      fakeContext.move();
      vi.advanceTimersByTime(16);
      expect(clock.readStand()).toBeUndefined();
      expectHeard(fakeContext, clock.read(), quantum);
    },
  );

  it.each([
    { name: 'whole milliseconds', originStepMs: 0 },
    { name: 'a time origin that moves by 1 ms', originStepMs: 1 },
  ])('tells no stand of an even output by a clock of $name', (clockCase) => {
    const { timeOrigin } = performance;
    const readOrigin = vi.spyOn(performance, 'timeOrigin', 'get');
    const stands: string[] = [];
    for (const [startMs, timerUntoldMs] of clockPhases) {
      readOrigin.mockReturnValue(timeOrigin);
      const fakeContext = createFakeContext(quantum);
      vi.advanceTimersByTime(startMs);
      const clock = createEngineOutputClock(fakeContext.context, 'quantum');
      let playedMs = 0;
      for (let frame = 1; frame <= 300; frame += 1) {
        const frameMs = frame * pageFrameMs;
        fakeContext.setUntold(timerUntoldMs);
        vi.advanceTimersByTime(Math.floor(frameMs) - playedMs);
        playedMs = Math.floor(frameMs);
        fakeContext.setUntold(frameMs - playedMs);
        if (frame === 200) {
          readOrigin.mockReturnValue(timeOrigin + clockCase.originStepMs);
        }
        if (clock.readStand() !== undefined) {
          stands.push(`${startMs} + ${timerUntoldMs} ms, frame ${frame}`);
        }
      }
      vi.clearAllTimers();
    }
    expect(stands).toEqual([]);
  });

  it('tells a stand of an output of 128 frames a block within two frames of the page', () => {
    for (let playedMs = 3000; playedMs < 3016; playedMs += 1) {
      const fakeContext = createFakeContext(quantum);
      const clock = createEngineOutputClock(fakeContext.context, 'quantum');
      for (let passedMs = 0; passedMs < playedMs; passedMs += 16) {
        vi.advanceTimersByTime(Math.min(16, playedMs - passedMs));
        expect(clock.readStand()).toBeUndefined();
      }
      fakeContext.stand();
      vi.advanceTimersByTime(16);
      clock.readStand();
      vi.advanceTimersByTime(16);
      expect(clock.readStand()).toBe(fakeContext.context.currentTime);
      vi.clearAllTimers();
    }
  });

  it('keeps every offset it publishes within 30 ms when currentTime moves by 85 ms', () => {
    const fakeContext = createFakeContext(4096 / 48_000);
    fakeContext.setOutputLatency(speakers);
    const clock = createEngineOutputClock(fakeContext.context, 'quantum');
    const expectMoving = (durationMs: number) => {
      for (let passed = 0; passed < durationMs; passed += 16) {
        vi.advanceTimersByTime(16);
        expect(clock.readStand()).toBeUndefined();
      }
    };
    expectMoving(10_000);
    const shifts: number[] = [];
    clock.subscribe((reading) => {
      shifts.push(reading.clockOffset - fakeContext.heardClockOffset(quantum));
    });
    expectMoving(20_000);

    expect(shifts.length).toBeGreaterThan(0);
    expect(Math.max(...shifts) - Math.min(...shifts)).toBeLessThan(0.03);
  });
});

describe('engine output clock by the timestamp', () => {
  it('hears an output with no timestamp by its latency and reports no latency apart, as Chromium of Android', () => {
    const fakeContext = createWebKitContext((renderedTime) => renderedTime);
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), speakers + baseLatency);
    expect(clock.read()?.reportedLatency).toBeUndefined();
  });

  it('hears an output with a moving timestamp by the timestamp', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), 0.001);
  });
});
