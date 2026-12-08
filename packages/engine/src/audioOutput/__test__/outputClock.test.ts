import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createEngineOutputClock } from '../outputClock.js';

const heardDelay = 0.07;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

type ReportContextTime = (currentTime: number, nowMs: number) => number;

const createFakeContext = (quantum = 0) => {
  const listeners = new Map<string, (() => void)[]>();
  let state: AudioContextState = 'running';
  let frozenTime = 10;
  let runStartMs = performance.now();
  let reportContextTime: ReportContextTime | undefined = undefined;
  let reporting = true;
  let outputLatency = 0.05;
  let standing: { elapsed: number; timestamp: AudioTimestamp } | undefined =
    undefined;
  const readElapsed = () => {
    if (state !== 'running') {
      return 0;
    }
    return standing
      ? standing.elapsed
      : (performance.now() - runStartMs) / 1000;
  };
  const readRenderedTime = () => frozenTime + readElapsed();
  const readCurrentTime = () =>
    quantum > 0
      ? frozenTime + Math.ceil(readElapsed() / quantum) * quantum
      : readRenderedTime();
  const emit = (type: string) => {
    for (const listener of listeners.get(type) ?? []) {
      listener();
    }
  };
  const readTimestamp = (): AudioTimestamp =>
    reporting
      ? {
          contextTime: reportContextTime
            ? reportContextTime(readRenderedTime(), performance.now())
            : readRenderedTime() - heardDelay,
          performanceTime: performance.now(),
        }
      : { contextTime: 0, performanceTime: 0 };
  const context = fake<AudioContext>({
    get state() {
      return state;
    },
    get currentTime() {
      return readCurrentTime();
    },
    get outputLatency() {
      return reporting ? outputLatency : 0;
    },
    baseLatency: 0.02,
    getOutputTimestamp: () => standing?.timestamp ?? readTimestamp(),
    addEventListener: (type: string, listener: () => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
  });
  return {
    context,
    suspend: () => {
      frozenTime = readCurrentTime();
      state = 'suspended';
      emit('statechange');
    },
    resume: () => {
      runStartMs = performance.now();
      state = 'running';
      emit('statechange');
    },
    report: (next: ReportContextTime) => {
      reportContextTime = next;
    },
    setReporting: (next: boolean) => {
      reporting = next;
    },
    setOutputLatency: (next: number) => {
      outputLatency = next;
    },
    changeSink: () => {
      emit('sinkchange');
    },
    lose: (seconds: number) => {
      frozenTime -= seconds;
    },
    stand: () => {
      standing = { elapsed: readElapsed(), timestamp: readTimestamp() };
    },
    move: () => {
      if (standing) {
        runStartMs = performance.now() - standing.elapsed * 1000;
        standing = undefined;
      }
    },
    heardClockOffset: (delay: number) =>
      readRenderedTime() -
      delay -
      (performance.timeOrigin + performance.now()) / 1000,
  };
};

const expectHeard = (
  fakeContext: ReturnType<typeof createFakeContext>,
  reading: { renderAhead: number; clockOffset: number } | undefined,
  delay: number,
) => {
  expect(reading?.renderAhead).toBeCloseTo(delay, 3);
  expect(reading?.clockOffset).toBeCloseTo(
    fakeContext.heardClockOffset(delay),
    3,
  );
};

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
        vi.advanceTimersByTime(25000);
        fakeContext.lose(lost);
        vi.advanceTimersByTime(10000);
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

  it('keeps reading the timestamp of the same output by the timestamp', () => {
    const fakeContext = createWebKitContext();
    const clock = createEngineOutputClock(fakeContext.context, 'timestamp');
    vi.advanceTimersByTime(3000);

    expectHeard(fakeContext, clock.read(), 0.001);
  });
});
