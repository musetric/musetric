import { meanLevel } from './levels.es.js';

const leastBlocks = 30;
const mostLateBlocks = 3;
const underLoudnessDb = 25;
const leastLikeness = 0.7;

const withoutDepths = (levels: readonly number[]): number[] => {
  const least = meanLevel(levels) - underLoudnessDb;
  return levels.map((level) => Math.max(least, level));
};

const compare = (left: readonly number[], right: readonly number[]): number => {
  const count = Math.min(left.length, right.length);
  let leftSum = 0;
  let rightSum = 0;
  let leftSquares = 0;
  let rightSquares = 0;
  let products = 0;
  for (let block = 0; block < count; block += 1) {
    leftSum += left[block];
    rightSum += right[block];
    leftSquares += left[block] ** 2;
    rightSquares += right[block] ** 2;
    products += left[block] * right[block];
  }
  const spread = Math.sqrt(
    (leftSquares - leftSum ** 2 / count) *
      (rightSquares - rightSum ** 2 / count),
  );
  return spread > 0 ? (products - (leftSum * rightSum) / count) / spread : 0;
};

export const followsLead = (
  lead: readonly number[],
  voice: readonly number[],
): boolean => {
  if (voice.length < leastBlocks) {
    return false;
  }
  const leadLevels = withoutDepths(lead);
  const voiceLevels = withoutDepths(voice);
  for (let late = -mostLateBlocks; late <= mostLateBlocks; late += 1) {
    const likeness = compare(
      leadLevels.slice(Math.max(0, -late)),
      voiceLevels.slice(Math.max(0, late)),
    );
    if (likeness >= leastLikeness) {
      return true;
    }
  }
  return false;
};
