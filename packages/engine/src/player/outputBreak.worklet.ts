const memoryMs = 1000;
const sleepMs = 5000;

export type ObserveOutputBreak = (
  frameCount: number,
) => number | 'slept' | undefined;

export const createOutputBreak = (
  sampleRate: number,
  breakMs: number,
): ObserveOutputBreak => {
  const calls = { lastMs: 0, askedMs: 0 };
  const latest = { sinceMs: 0, earlierMs: 0, recentMs: 0 };
  const frameMs = 1000 / sampleRate;

  const remember = (nowMs: number, lateMs: number) => {
    if (Math.abs(nowMs - latest.sinceMs) < memoryMs) {
      latest.recentMs = Math.max(latest.recentMs, lateMs);
      return;
    }
    latest.sinceMs = nowMs;
    latest.earlierMs = latest.recentMs;
    latest.recentMs = lateMs;
  };

  return (frameCount) => {
    const nowMs = Date.now();
    const lateMs = nowMs - calls.askedMs;
    const behindMs = lateMs - Math.max(latest.earlierMs, latest.recentMs);
    const brokeAtMs = behindMs > breakMs ? calls.lastMs : undefined;
    remember(nowMs, lateMs);
    calls.askedMs += frameCount * frameMs;
    calls.lastMs = nowMs;
    return behindMs < sleepMs ? brokeAtMs : 'slept';
  };
};
