import {
  canGiveGain,
  type EngineState,
  type TakeLoudness,
  type VoiceLevelState,
} from '@musetric/engine';

const audibleChangeDb = 2;
const leastShiftSeconds = 0.12;
const newShiftSeconds = 0.05;

export type TakeWord =
  | { kind: 'broken' }
  | { kind: 'none' }
  | { kind: 'far'; offsetDb: number }
  | { kind: 'steady'; offsetDb: number }
  | { kind: 'uneven'; offsetDb: number; leastDb: number; mostDb: number }
  | { kind: 'shift'; lateSeconds: number; calibrated: boolean };

export type LoudnessWord = Extract<TakeWord, { kind: 'steady' | 'far' }>;

export const isLoudnessWord = (word: TakeWord): word is LoudnessWord =>
  word.kind === 'steady' || word.kind === 'far';

export const loudnessWords: TakeWord['kind'][] = ['steady', 'far'];

export const passingWords: TakeWord['kind'][] = [
  'broken',
  'none',
  'uneven',
  'shift',
];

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
  microphone?: Pick<VoiceLevelState, 'gainDb' | 'asideDb'>,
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
  if (kind === 'uneven' && offset) {
    const asideDb = microphone?.asideDb ?? 0;
    return {
      kind,
      offsetDb: offset.offsetDb,
      leastDb: offset.leastDb + asideDb,
      mostDb: offset.mostDb + asideDb,
    };
  }
  return kind === 'steady' &&
    offset &&
    microphone &&
    canGiveGain(microphone.gainDb - offset.offsetDb)
    ? { kind, offsetDb: offset.offsetDb }
    : undefined;
};

const isSameWord = (one: TakeWord, other: TakeWord): boolean => {
  if (one.kind === 'shift' && other.kind === 'shift') {
    return (
      one.calibrated === other.calibrated &&
      Math.abs(one.lateSeconds - other.lateSeconds) < newShiftSeconds
    );
  }
  if (!('offsetDb' in one && 'offsetDb' in other)) {
    return one.kind === other.kind;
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
  const { kind } = heard.word;
  if (kind === 'far') {
    return true;
  }
  const compared =
    kind === 'uneven' || kind === 'steady' ? before : before.slice(-1);
  return !compared.some((earlier) => isSame(heard, earlier));
};
