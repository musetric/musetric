export const hostSilenceMs = 4000;

export const hostRetryDelayMs = (attempt: number): number =>
  Math.min(500 * 2 ** attempt, 2000);
