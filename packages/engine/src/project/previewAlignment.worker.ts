export const alignFrames = 1_024;
export const mostLagFrames = 1_024;
const nearLagFrames = 16;
const searchSpacingFrames = 16_384;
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
  for (let index = 0; index < own.length; index += 1) {
    const drawn = Number.isNaN(under[at + index]) ? 0 : under[at + index];
    product += own[index] * drawn;
    ownPower += own[index] * own[index];
    underPower += drawn * drawn;
  }
  return ownPower > 0 && underPower > 0
    ? product / Math.sqrt(ownPower * underPower)
    : 0;
};

const bestWithin = (own: Float32Array, under: Float32Array, reach: number) => {
  let best = { lag: 0, likeness: likenessAt(own, under, mostLagFrames) };
  for (let lag = -reach; lag <= reach; lag += 1) {
    const likeness = likenessAt(own, under, mostLagFrames + lag);
    if (likeness > best.likeness) {
      best = { lag, likeness };
    }
  }
  return best;
};

const nearLag = (own: Float32Array, under: Float32Array) => {
  if (own.length < alignFrames || levelOf(own) < quietLevel) {
    return 0;
  }
  const kept = likenessAt(own, under, mostLagFrames);
  const best = bestWithin(own, under, nearLagFrames);
  if (best.likeness < keptLikeness) {
    return undefined;
  }
  return 1 - kept > 2 * (1 - best.likeness) ? best.lag : 0;
};

export type LagSearch = {
  searchedAt: number | undefined;
};

export const lagOf = (
  own: Float32Array,
  under: Float32Array,
  end: number,
  search: LagSearch,
) => {
  const near = nearLag(own, under);
  if (near !== undefined) {
    return near;
  }
  if (
    Number.isNaN(under[0]) ||
    Number.isNaN(under[under.length - 1]) ||
    (search.searchedAt !== undefined &&
      end - search.searchedAt < searchSpacingFrames)
  ) {
    return 0;
  }
  const best = bestWithin(own, under, mostLagFrames);
  const moved = best.likeness >= leastLikeness && best.lag !== 0;
  search.searchedAt = moved ? undefined : end;
  return moved ? best.lag : 0;
};
