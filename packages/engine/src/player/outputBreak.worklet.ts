const aheadLimitMs = 100;
const sleepMs = 5000;

export type ObserveOutputBreak = (frameCount: number) => number | undefined;

export const createOutputBreak = (
  sampleRate: number,
  breakMs: number,
): ObserveOutputBreak => {
  const calls = { lastMs: 0, aheadMs: 0 };
  const frameMs = 1000 / sampleRate;

  return (frameCount) => {
    const nowMs = Date.now();
    const behindMs = nowMs - calls.lastMs - calls.aheadMs;
    const brokeAtMs =
      behindMs > breakMs && behindMs < sleepMs ? calls.lastMs : undefined;
    calls.aheadMs = Math.min(
      Math.max(-behindMs, 0) + frameCount * frameMs,
      aheadLimitMs,
    );
    calls.lastMs = nowMs;
    return brokeAtMs;
  };
};
