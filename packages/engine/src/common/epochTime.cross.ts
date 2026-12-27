// eslint-disable-next-line musetric/no-projection-constants -- WebKit moves the origin while the page lives, so it is read once
const startedAt = performance.timeOrigin;

export const toEpochMs = (performanceMs: number): number =>
  startedAt + performanceMs;

export const readEpochMs = (): number => toEpochMs(performance.now());
