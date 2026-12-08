const trimmedShare = 0.2;

export const median = (values: readonly number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
};

export const trimmed = (values: readonly number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  const cut = Math.floor(sorted.length * trimmedShare);
  return sorted.slice(cut, sorted.length - cut);
};

export const trimmedMean = (values: readonly number[]) => {
  const kept = trimmed(values);
  return kept.reduce((sum, value) => sum + value, 0) / kept.length;
};

export const pushWithin = (values: number[], value: number, size: number) => {
  values.push(value);
  if (values.length > size) {
    values.shift();
  }
};

export const isWithinSpread = (
  values: readonly number[],
  value: number,
  leastSpread: number,
) =>
  Math.abs(value - median(values)) <=
  Math.max(leastSpread, Math.max(...values) - Math.min(...values));
