export const alignFrames = 1_024;
export const mostLagFrames = 1_024;
const nearLagFrames = 16;
const searchSpacingFrames = 16_384;
const leastCompared = alignFrames / 2;
const keptLikeness = 0.95;
const leastLikeness = 0.9;
const quietLevel = 1e-4;

const levelOf = (samples: Float32Array) => {
  let power = 0;
  for (const sample of samples) {
    power += sample * sample;
  }
  return Math.sqrt(power / samples.length);
};

const likenessAt = (own: Float32Array, under: Float32Array, at: number) => {
  let product = 0;
  let ownPower = 0;
  let underPower = 0;
  let compared = 0;
  for (let index = 0; index < own.length; index += 1) {
    if (!Number.isNaN(under[at + index])) {
      const drawn = under[at + index];
      product += own[index] * drawn;
      ownPower += own[index] * own[index];
      underPower += drawn * drawn;
      compared += 1;
    }
  }
  if (compared < leastCompared) {
    return undefined;
  }
  return ownPower > 0 && underPower > 0
    ? product / Math.sqrt(ownPower * underPower)
    : 0;
};

const bestWithin = (own: Float32Array, under: Float32Array, reach: number) => {
  const kept = likenessAt(own, under, mostLagFrames) ?? 0;
  let best = { lag: 0, likeness: kept };
  for (let lag = reach; lag >= -reach; lag -= 1) {
    const likeness = likenessAt(own, under, mostLagFrames + lag);
    if (likeness === undefined) {
      return undefined;
    }
    if (likeness > best.likeness) {
      best = { lag, likeness };
    }
  }
  return { ...best, kept };
};

const isClearlyMoreAlike = (likeness: number, other: number) =>
  1 - other > 2 * (1 - likeness);

export type AlignedPreview = {
  previewEnd: number;
  clockEnd: number;
  searchedAt: number | undefined;
};

export const lagOf = (
  own: Float32Array,
  under: Float32Array,
  end: number,
  preview: AlignedPreview,
) => {
  if (own.length < alignFrames || levelOf(own) < quietLevel) {
    return 0;
  }
  const staysByClock = (lag: number) =>
    Math.abs(preview.previewEnd - lag - preview.clockEnd) <= mostLagFrames;
  const near = bestWithin(own, under, nearLagFrames);
  if (!near) {
    return 0;
  }
  if (near.likeness >= keptLikeness) {
    return isClearlyMoreAlike(near.likeness, near.kept) &&
      staysByClock(near.lag)
      ? near.lag
      : 0;
  }
  if (
    preview.searchedAt !== undefined &&
    end - preview.searchedAt < searchSpacingFrames
  ) {
    return 0;
  }
  const far = bestWithin(own, under, mostLagFrames);
  if (!far) {
    return 0;
  }
  const isFound =
    far.likeness >= leastLikeness &&
    isClearlyMoreAlike(far.likeness, near.likeness) &&
    staysByClock(far.lag);
  preview.searchedAt = isFound ? undefined : end;
  return isFound ? far.lag : 0;
};
