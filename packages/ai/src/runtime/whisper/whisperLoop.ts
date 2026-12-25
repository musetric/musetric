const longestPeriod = 32;
const leastTokens = 64;
const leastRounds = 6;

export const endsInLoop = (ids: bigint[], firstSpecial: number): boolean => {
  for (let period = 1; period <= longestPeriod; period++) {
    const needed = Math.max(leastTokens, period * leastRounds);
    if (ids.length < needed) {
      return false;
    }
    const tail = ids.slice(-needed);
    const repeats = tail.every(
      (id, index) =>
        id < firstSpecial && (index < period || id === tail[index - period]),
    );
    if (repeats) {
      return true;
    }
  }
  return false;
};
