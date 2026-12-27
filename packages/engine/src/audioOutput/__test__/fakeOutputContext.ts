import { expect } from 'vitest';
import { readEpochMs } from '../../common/epochTime.cross.js';

export const heardDelay = 0.07;
export const suspendMs = 5;
export const resumeMs = 40;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

type ReportContextTime = (currentTime: number, nowMs: number) => number;

export const createFakeContext = (quantum = 0) => {
  const listeners = new Map<string, (() => void)[]>();
  let state: AudioContextState = 'running';
  let frozenTime = 10;
  let runStartMs = performance.now();
  let reportContextTime: ReportContextTime | undefined = undefined;
  let reporting = true;
  let untoldMs = 0;
  let outputLatency = 0.05;
  let lateStateEvents = false;
  let callbackMs: number | undefined = undefined;
  let standing:
    { elapsed: number; timestamp: AudioTimestamp | undefined } | undefined =
    undefined;
  const readElapsed = () => {
    if (state !== 'running') {
      return 0;
    }
    return standing
      ? standing.elapsed
      : (performance.now() + untoldMs - runStartMs) / 1000;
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
  const emitState = () => {
    if (lateStateEvents) {
      setTimeout(() => {
        emit('statechange');
      }, 0);
    } else {
      emit('statechange');
    }
  };
  const suspendNow = () => {
    frozenTime = readCurrentTime();
    if (standing) {
      standing = { ...standing, elapsed: 0 };
    }
    state = 'suspended';
    emitState();
  };
  const resumeNow = () => {
    runStartMs = performance.now();
    state = 'running';
    emitState();
  };
  const readTimestamp = (): AudioTimestamp => {
    if (!reporting) {
      return { contextTime: 0, performanceTime: 0 };
    }
    const nowMs = performance.now();
    const performanceTime =
      callbackMs === undefined || state !== 'running'
        ? nowMs
        : nowMs - ((nowMs - runStartMs) % callbackMs);
    const renderedTime = readRenderedTime() - (nowMs - performanceTime) / 1000;
    return {
      contextTime: reportContextTime
        ? reportContextTime(renderedTime, performanceTime)
        : renderedTime - heardDelay,
      performanceTime,
    };
  };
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
    sampleRate: 48_000,
    baseLatency: 0.02,
    getOutputTimestamp: () => standing?.timestamp ?? readTimestamp(),
    addEventListener: (type: string, listener: () => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    suspend: async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, suspendMs);
      });
      suspendNow();
    },
    resume: async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, resumeMs);
      });
      resumeNow();
    },
  });
  return {
    context,
    suspend: suspendNow,
    resume: resumeNow,
    report: (next: ReportContextTime) => {
      reportContextTime = next;
    },
    deferStateEvents: () => {
      lateStateEvents = true;
    },
    tellOncePer: (ms: number) => {
      callbackMs = ms;
    },
    setUntold: (ms: number) => {
      untoldMs = ms;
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
    stand: (timestamp: 'stands' | 'moves' = 'stands') => {
      standing = {
        elapsed: readElapsed(),
        timestamp: timestamp === 'stands' ? readTimestamp() : undefined,
      };
    },
    move: () => {
      if (standing) {
        runStartMs = performance.now() - standing.elapsed * 1000;
        standing = undefined;
      }
    },
    heardClockOffset: (delay: number) =>
      readRenderedTime() - delay - readEpochMs() / 1000,
  };
};

export const expectHeard = (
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
