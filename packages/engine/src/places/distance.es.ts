export const unitCents = 50;
export const unitSeconds = 0.15;
export const farthestDistance = 4;
export const nearDistance = 1;

export type Miss = {
  cents: number;
  lateSeconds: number;
};

export const measureDistance = (miss: Miss): number =>
  Math.hypot(miss.cents / unitCents, miss.lateSeconds / unitSeconds);
