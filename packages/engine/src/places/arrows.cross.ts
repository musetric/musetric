import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import { farthestDistance } from './distance.es.js';
import { type SeenMiss } from './misses.cross.js';
import { isLongEnough } from './notes.es.js';
import { type MissedPatch, type MissedStep } from './patches.cross.js';
import { median, type PitchPair, type StepSpan } from './pitch.es.js';
import { type MissRun } from './runs.es.js';
import { type VoiceCloseness } from './seenSteps.cross.js';

const calmSeconds = 0.1;
const leastSeconds = 0.05;
const paleCents = 100;
const nearestSungSeconds = 0.12;
const tailSeconds = 0.15;

const getOff = (steps: readonly MissedStep[]): number =>
  median(steps.map((missed) => missed.off));

const getSung = (steps: readonly MissedStep[]): number =>
  median(steps.map((missed) => missed.sung));

const priceSteps = (steps: readonly MissedStep[]): number => {
  const sung = steps.map((missed) => missed.sung);
  const roams = Math.max(...sung) - Math.min(...sung);
  const pale =
    farthestDistance -
    steps.reduce((sum, missed) => sum + missed.distance, 0) / steps.length;
  return roams + pale * paleCents;
};

const findCalmSteps = (
  patch: MissedPatch,
  stepSeconds: number,
): readonly MissedStep[] => {
  const count = Math.round(calmSeconds / stepSeconds);
  const aside = patch.steps.filter(
    (missed) => Math.sign(missed.off) === patch.side,
  );
  const far = aside.filter((missed) => missed.closeness === 'far');
  const own =
    [far, aside].find((steps) => steps.length * stepSeconds >= leastSeconds) ??
    patch.steps;
  const calm = own
    .slice(0, Math.max(0, own.length - count + 1))
    .map((_, index) => own.slice(index, index + count))
    .filter((part) => part[count - 1].step === part[0].step + count - 1)
    .map((part) => ({ part, price: priceSteps(part) }))
    .toSorted((left, right) => left.price - right.price)
    .at(0);
  return calm?.part ?? own;
};

export type NotePoint = {
  seconds: number;
  cents: number;
};

export type NoteArrow = {
  turn: 'up' | 'down' | 'left' | 'right';
  tail: NotePoint;
  head: NotePoint;
  closeness: VoiceCloseness;
  missIndex: number;
  weight: number;
  wordIndex?: number;
};

type DrawnArrow = Pick<NoteArrow, 'turn' | 'tail' | 'head' | 'closeness'> & {
  own: StepSpan;
};

const drawPitchArrow = (patch: MissedPatch, pair: PitchPair): DrawnArrow => {
  const calm = findCalmSteps(patch, pair.stepSeconds);
  const { step, closeness } = calm[Math.floor(calm.length / 2)];
  const seconds = step * pair.stepSeconds;
  const cents = getSung(calm);
  const off = getOff(calm);
  return {
    turn: off > 0 ? 'down' : 'up',
    tail: { seconds, cents },
    head: { seconds, cents: cents - off },
    closeness,
    own: { from: calm[0].step, to: calm[calm.length - 1].step + 1 },
  };
};

const findSungStep = (step: number, pair: PitchPair): number => {
  const reach = Math.round(nearestSungSeconds / pair.stepSeconds);
  const near = Array.from({ length: reach + 1 }, (_, away) => [
    step + away,
    step - away,
  ]).flat();
  return near.find((other) => pair.recording[other]) ?? step;
};

const drawTimeArrow = (
  note: StepSpan,
  run: MissRun,
  pair: PitchPair,
): Omit<DrawnArrow, 'closeness' | 'own'> => {
  const { stepSeconds, lead, recording } = pair;
  const lateSteps = Math.round(run.lateSeconds / stepSeconds);
  const from = findSungStep(note.from + lateSteps, pair);
  const sung = recording
    .subarray(from, from + Math.round(tailSeconds / stepSeconds))
    .filter((cents) => cents > 0);
  const cents = sung.length > 0 ? median([...sung]) : lead[note.from];
  return {
    turn: lateSteps > 0 ? 'left' : 'right',
    tail: { seconds: from * stepSeconds, cents },
    head: { seconds: (from - lateSteps) * stepSeconds, cents },
  };
};

const findWord = (
  span: StepSpan,
  words: readonly SongSpan[],
  stepSeconds: number,
): number | undefined => {
  const seconds = {
    start: span.from * stepSeconds,
    end: span.to * stepSeconds,
  };
  const middle = (seconds.start + seconds.end) / 2;
  const found = words
    .map((word, index) => ({
      index,
      common: getCommonSeconds(word, seconds),
      away: Math.abs((word.start + word.end) / 2 - middle),
    }))
    .toSorted(
      (left, right) => right.common - left.common || left.away - right.away,
    )
    .at(0);
  return found?.index;
};

export type DrawArrowsOptions = {
  pair: PitchPair;
  notes: readonly StepSpan[];
  words: readonly SongSpan[];
};

export const drawArrows = (
  miss: SeenMiss,
  missIndex: number,
  options: DrawArrowsOptions,
): NoteArrow[] => {
  const { pair, notes, words } = options;
  const { stepSeconds } = pair;
  const { patches, late } = miss;
  if (!late) {
    return patches.map((patch) => {
      const { own, ...arrow } = drawPitchArrow(patch, pair);
      const wordIndex = findWord(own, words, stepSeconds);
      return { ...arrow, missIndex, weight: patch.weight, wordIndex };
    });
  }
  const first = notes.find(
    (note) =>
      note.from < late.to &&
      note.to > late.from &&
      isLongEnough(note, stepSeconds),
  );
  if (!first) {
    return [];
  }
  const steps = patches.flatMap((patch) => patch.steps);
  return [
    {
      ...drawTimeArrow(first, late, pair),
      closeness: steps.some((step) => step.closeness === 'far') ? 'far' : 'off',
      missIndex,
      weight: patches.reduce((sum, patch) => sum + patch.weight, 0),
      wordIndex: findWord(first, words, stepSeconds),
    },
  ];
};
