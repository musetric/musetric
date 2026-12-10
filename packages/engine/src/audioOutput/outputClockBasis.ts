const staleTimestampMs = 100;

export const renderQuantumFrameCount = 128;

type WebKitWindow = Window & {
  GestureEvent?: unknown;
};

export const isWebKit = (): boolean => {
  const target: WebKitWindow = window;
  return target.GestureEvent !== undefined;
};

export type OutputClockBasis = 'timestamp' | 'quantum';

export const readOutputClockBasis = (): OutputClockBasis =>
  isWebKit() ? 'quantum' : 'timestamp';

export type Heard = {
  contextTime: number;
  performanceMs: number;
  reported: boolean;
  standing: boolean;
};

type ReadHeard = (context: AudioContext, nowMs: number) => Heard;

const readHeardByQuantum: ReadHeard = (context, nowMs) => ({
  contextTime:
    context.currentTime - renderQuantumFrameCount / context.sampleRate,
  performanceMs: nowMs,
  reported: false,
  standing: false,
});

const readHeardByTimestamp: ReadHeard = (context, nowMs) => {
  const { currentTime } = context;
  const timestamp = context.getOutputTimestamp();
  const { contextTime = 0, performanceTime = 0 } = timestamp;
  const given =
    contextTime > 0 && contextTime < currentTime && performanceTime > 0;
  const fresh = nowMs - performanceTime < staleTimestampMs;
  if (
    given &&
    fresh &&
    contextTime + (nowMs - performanceTime) / 1000 < currentTime
  ) {
    return {
      contextTime,
      performanceMs: performanceTime,
      reported: true,
      standing: false,
    };
  }
  return {
    contextTime:
      context.currentTime - (context.outputLatency || 0) - context.baseLatency,
    performanceMs: nowMs,
    reported: false,
    standing: given && !fresh,
  };
};

export const heardReaders: Record<OutputClockBasis, ReadHeard> = {
  timestamp: readHeardByTimestamp,
  quantum: readHeardByQuantum,
};

type ReadReportedLatency = (context: AudioContext) => number | undefined;

export const reportedLatencyReaders: Record<
  OutputClockBasis,
  ReadReportedLatency
> = {
  timestamp: () => undefined,
  quantum: (context) =>
    context.outputLatency > 0
      ? context.outputLatency + context.baseLatency
      : undefined,
};
