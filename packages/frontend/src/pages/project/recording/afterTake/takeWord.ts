import { type EngineState, type TakeLoudness } from '@musetric/engine';

const audibleChangeDb = 2;
const leastShiftSeconds = 0.12;
const newShiftSeconds = 0.05;

export type TakeWord =
  | { kind: 'none' }
  | { kind: 'far'; offsetDb: number }
  | { kind: 'uneven'; offsetDb: number; leastDb: number; mostDb: number }
  | { kind: 'shift'; lateSeconds: number; calibrated: boolean };

export type SungTiming = Pick<
  EngineState,
  'latencySource' | 'latencyConfirmed'
> & { lateSeconds: number | undefined };

const findShiftWord = (timing: SungTiming): TakeWord | undefined => {
  const { lateSeconds, latencySource, latencyConfirmed } = timing;
  if (
    lateSeconds === undefined ||
    Math.abs(lateSeconds) < leastShiftSeconds ||
    latencyConfirmed
  ) {
    return undefined;
  }
  return {
    kind: 'shift',
    lateSeconds,
    calibrated: latencySource === 'calibrated',
  };
};

export const findTakeWord = (
  loudness: TakeLoudness,
  timing: SungTiming,
): TakeWord | undefined => {
  const { kind, offset } = loudness;
  if (kind === 'none') {
    return { kind };
  }
  if (kind === 'far' && offset) {
    return { kind, offsetDb: offset.offsetDb };
  }
  const shift = findShiftWord(timing);
  if (shift) {
    return shift;
  }
  return kind === 'uneven' && offset ? { kind, ...offset } : undefined;
};

const isSameWord = (one: TakeWord, other: TakeWord): boolean => {
  if (one.kind === 'shift' && other.kind === 'shift') {
    return (
      one.calibrated === other.calibrated &&
      Math.abs(one.lateSeconds - other.lateSeconds) < newShiftSeconds
    );
  }
  if (!('offsetDb' in one && 'offsetDb' in other)) {
    return one.kind === 'none' && other.kind === 'none';
  }
  return (
    one.kind === other.kind &&
    Math.abs(one.offsetDb - other.offsetDb) < audibleChangeDb
  );
};

export type HeardWord = {
  takeId: string;
  gainDb: number;
  word: TakeWord | undefined;
};

const isSame = (one: HeardWord, other: HeardWord) =>
  one.word !== undefined &&
  other.word !== undefined &&
  (one.word.kind === 'shift' || one.gainDb === other.gainDb) &&
  isSameWord(one.word, other.word);

export const isNews = (heard: HeardWord, before: readonly HeardWord[]) => {
  if (!heard.word) {
    return false;
  }
  const compared = heard.word.kind === 'uneven' ? before : before.slice(-1);
  return !compared.some((earlier) => isSame(heard, earlier));
};
