const staleTimestampMs = 100;

export type OutputDelaySource = 'timestamp' | 'latency';

type WebKitWindow = Window & {
  GestureEvent?: unknown;
};

export const readOutputDelaySource = (): OutputDelaySource => {
  const target: WebKitWindow = window;
  return target.GestureEvent === undefined ? 'timestamp' : 'latency';
};

export type Heard = {
  contextTime: number;
  performanceMs: number;
  reported: boolean;
  standing: boolean;
};

type ReadHeard = (
  context: AudioContext,
  nowMs: number,
  keptDelay?: number,
) => Heard;

const readHeardByLatency: ReadHeard = (context, nowMs, keptDelay) => ({
  contextTime:
    context.currentTime -
    (context.outputLatency > 0
      ? context.outputLatency + context.baseLatency
      : (keptDelay ?? context.baseLatency)),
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
    ...readHeardByLatency(context, nowMs),
    standing: given && !fresh,
  };
};

export const heardReaders: Record<OutputDelaySource, ReadHeard> = {
  timestamp: readHeardByTimestamp,
  latency: readHeardByLatency,
};
