export const clampShare = (value: number): number =>
  Math.max(0, Math.min(1, value));

export const mix = (from: number, to: number, share: number): number =>
  from + (to - from) * share;

export const easeInOut = (value: number): number => {
  const share = clampShare(value);
  return share ** 3 * (share * (share * 6 - 15) + 10);
};

export const smoothStep = (value: number): number => {
  const share = clampShare(value);
  return share * share * (3 - 2 * share);
};
