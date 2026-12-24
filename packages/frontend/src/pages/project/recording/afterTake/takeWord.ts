import { type TakeLoudness } from '@musetric/engine';

const audibleChangeDb = 2;

export type TakeWord =
  | { kind: 'none' }
  | { kind: 'far'; offsetDb: number }
  | { kind: 'uneven'; offsetDb: number; leastDb: number; mostDb: number };

export const findTakeWord = (loudness: TakeLoudness): TakeWord | undefined => {
  const { kind, offset } = loudness;
  if (kind === 'none') {
    return { kind };
  }
  if (kind === 'far' && offset) {
    return { kind, offsetDb: offset.offsetDb };
  }
  if (kind === 'uneven' && offset) {
    return { kind, ...offset };
  }
  return undefined;
};

const offsetOf = (word: TakeWord) => (word.kind === 'none' ? 0 : word.offsetDb);

export type HeardWord = {
  takeId: string;
  gainDb: number;
  word: TakeWord | undefined;
};

const isSame = (one: HeardWord, other: HeardWord) =>
  one.word !== undefined &&
  other.word !== undefined &&
  one.word.kind === other.word.kind &&
  one.gainDb === other.gainDb &&
  Math.abs(offsetOf(one.word) - offsetOf(other.word)) < audibleChangeDb;

export const isNews = (heard: HeardWord, before: readonly HeardWord[]) => {
  if (!heard.word) {
    return false;
  }
  const compared = heard.word.kind === 'uneven' ? before : before.slice(-1);
  return !compared.some((earlier) => isSame(heard, earlier));
};
