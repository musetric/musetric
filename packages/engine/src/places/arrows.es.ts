import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import { getHeldSpan, isLongEnough } from './notes.es.js';
import {
  foldBeside,
  median,
  type PitchPair,
  type StepSpan,
} from './pitch.es.js';
import { type MissRun } from './runs.es.js';

const calmSeconds = 0.1;
const asideCentsInStep = 0.5;
const nearestSungSeconds = 0.12;
const tailSeconds = 0.15;

type Miss = Pick<MissRun, 'from' | 'to' | 'kind' | 'cents' | 'lateSeconds'>;

type HeldStep = { step: number; sung: number; off: number };

const listHeldSteps = (
  note: StepSpan,
  miss: Miss,
  pair: PitchPair,
): HeldStep[] => {
  const held = getHeldSpan(note, pair.stepSeconds);
  const steps: HeldStep[] = [];
  for (let { from: step } = held; step < held.to; step += 1) {
    const sung = pair.recording[step];
    const lead = pair.lead[step];
    if (sung && lead) {
      steps.push({ step, sung, off: foldBeside(sung - lead, miss.cents) });
    }
  }
  return steps;
};

const getOff = (steps: readonly HeldStep[]): number =>
  median(steps.map((held) => held.off));

const getSung = (steps: readonly HeldStep[]): number =>
  median(steps.map((held) => held.sung));

const findCalmSteps = (
  steps: readonly HeldStep[],
  miss: Miss,
  pair: PitchPair,
): readonly HeldStep[] => {
  const count = Math.round(calmSeconds / pair.stepSeconds);
  const calm = steps
    .slice(0, Math.max(0, steps.length - count + 1))
    .map((first, index) => {
      const part = steps.slice(index, index + count);
      const sung = part.map((held) => held.sung);
      const roams = Math.max(...sung) - Math.min(...sung);
      const aside = Math.abs(index + (count - steps.length) / 2);
      const price =
        roams + Math.abs(getOff(part) - miss.cents) + aside * asideCentsInStep;
      const last = part.at(-1) ?? first;
      return { part, price, whole: last.step - first.step === count - 1 };
    })
    .filter((candidate) => candidate.whole)
    .toSorted((left, right) => left.price - right.price)
    .at(0);
  return calm?.part ?? steps;
};

export type NotePoint = {
  seconds: number;
  cents: number;
};

export type NoteArrow = {
  turn: 'up' | 'down' | 'left' | 'right';
  tail: NotePoint;
  head: NotePoint;
  wordIndex?: number;
};

type DrawnArrow = Omit<NoteArrow, 'wordIndex'> & { note: StepSpan };

const drawPitchArrow = (
  notes: readonly StepSpan[],
  miss: Miss,
  pair: PitchPair,
): DrawnArrow | undefined => {
  const worst = notes
    .map((note) => ({ note, steps: listHeldSteps(note, miss, pair) }))
    .filter((held) => held.steps.length > 0)
    .map((held) => ({ ...held, off: getOff(held.steps) }))
    .filter((held) => Math.sign(held.off) === Math.sign(miss.cents))
    .toSorted(
      (left, right) =>
        Math.abs(right.off) * right.steps.length -
        Math.abs(left.off) * left.steps.length,
    )
    .at(0);
  if (!worst) {
    return undefined;
  }
  const calm = findCalmSteps(worst.steps, miss, pair);
  const { step } = calm[Math.floor(calm.length / 2)];
  const seconds = step * pair.stepSeconds;
  const cents = getSung(calm);
  const off = getOff(calm);
  return {
    turn: off > 0 ? 'down' : 'up',
    tail: { seconds, cents },
    head: { seconds, cents: cents - off },
    note: worst.note,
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
  miss: Miss,
  pair: PitchPair,
): DrawnArrow => {
  const { stepSeconds, lead, recording } = pair;
  const lateSteps = Math.round(miss.lateSeconds / stepSeconds);
  const from = findSungStep(note.from + lateSteps, pair);
  const sung = recording
    .subarray(from, from + Math.round(tailSeconds / stepSeconds))
    .filter((cents) => cents > 0);
  const cents = sung.length > 0 ? median([...sung]) : lead[note.from];
  return {
    turn: lateSteps > 0 ? 'left' : 'right',
    tail: { seconds: from * stepSeconds, cents },
    head: { seconds: (from - lateSteps) * stepSeconds, cents },
    note,
  };
};

const findWord = (
  note: StepSpan,
  words: readonly SongSpan[],
  stepSeconds: number,
): number | undefined => {
  const span = {
    start: note.from * stepSeconds,
    end: note.to * stepSeconds,
  };
  const middle = (span.start + span.end) / 2;
  const found = words
    .map((word, index) => ({
      index,
      common: getCommonSeconds(word, span),
      away: Math.abs((word.start + word.end) / 2 - middle),
    }))
    .toSorted(
      (left, right) => right.common - left.common || left.away - right.away,
    )
    .at(0);
  return found?.index;
};

export type DrawArrowOptions = {
  pair: PitchPair;
  notes: readonly StepSpan[];
  words: readonly SongSpan[];
};

export const drawArrow = (
  miss: Miss,
  options: DrawArrowOptions,
): NoteArrow | undefined => {
  const { pair, notes, words } = options;
  const { stepSeconds } = pair;
  const own = notes.filter(
    (note) =>
      note.from < miss.to &&
      note.to > miss.from &&
      isLongEnough(note, stepSeconds),
  );
  const first = own.at(0);
  if (!first) {
    return undefined;
  }
  const drawn =
    miss.kind === 'pitch'
      ? drawPitchArrow(own, miss, pair)
      : drawTimeArrow(first, miss, pair);
  if (!drawn) {
    return undefined;
  }
  const { note, ...arrow } = drawn;
  return { ...arrow, wordIndex: findWord(note, words, stepSeconds) };
};
