import { farthestDistance, unitCents } from './distance.es.js';
import { type SungPhrase } from './phrases.es.js';
import { median, type PitchPair, type StepSpan } from './pitch.es.js';
import { listSeenSteps, type VoiceCloseness } from './seenSteps.cross.js';
import { joinEvenly } from './stretches.es.js';

const marginSeconds = 0.5;
const besideSeconds = 0.05;
const farthestCents = 1250;
const holeSeconds = 0.05;
const leastSeconds = 0.06;
const longestSeconds = 0.5;
const offShare = 0.25;

const cutSteady = (phrase: SungPhrase, pair: PitchPair) => {
  const { stepSeconds, lead, recording } = pair;
  const margin = Math.round(marginSeconds / stepSeconds);
  const first = Math.max(0, phrase.from - margin);
  const cut = lead.slice(first, phrase.to + margin);
  const steady = cut.map((_, index) => {
    const cents = recording[first + index + phrase.steadySteps];
    return cents ? cents - phrase.octaveCents : 0;
  });
  return { first, steady: { stepSeconds, lead: cut, recording: steady } };
};

const measureOffBeside = (step: number, pair: PitchPair): number => {
  const reach = Math.round(besideSeconds / pair.stepSeconds);
  const differences: number[] = [];
  for (let near = step - reach; near <= step + reach; near += 1) {
    const lead = pair.lead[near];
    const sung = pair.recording[near];
    if (lead && sung) {
      differences.push(sung - lead);
    }
  }
  return median(differences);
};

export type MissedStep = {
  step: number;
  sung: number;
  off: number;
  closeness: VoiceCloseness;
  distance: number;
};

const listMissedSteps = (
  phrase: SungPhrase,
  pair: PitchPair,
): (MissedStep | undefined)[] => {
  const { first, steady } = cutSteady(phrase, pair);
  const span = { from: phrase.from - first, to: phrase.to - first };
  return listSeenSteps(steady, span).map((seen, index) => {
    const { closeness, cents } = seen;
    const at = span.from + index;
    if ((closeness !== 'off' && closeness !== 'far') || !steady.lead[at]) {
      return undefined;
    }
    const off = measureOffBeside(at, steady);
    return Math.abs(off) > farthestCents
      ? undefined
      : {
          step: phrase.from + index + phrase.steadySteps,
          sung: steady.recording[at] + phrase.octaveCents,
          off,
          closeness,
          distance: Math.min(farthestDistance, cents / unitCents),
        };
  });
};

const weighSteps = (steps: readonly MissedStep[]): number =>
  steps.reduce(
    (sum, step) => sum + (step.closeness === 'far' ? 1 : offShare),
    0,
  );

const farKind = 2;

const getKind = (missed: MissedStep | undefined): number =>
  missed
    ? Math.sign(missed.off) * (missed.closeness === 'far' ? farKind : 1)
    : 0;

const cutLong = (span: StepSpan, longestSteps: number): StepSpan[] => {
  const { from, to } = span;
  const count = Math.ceil((to - from) / longestSteps);
  const cut = (index: number) =>
    from + Math.round((index * (to - from)) / count);
  return Array.from({ length: count }, (_, index) => ({
    from: cut(index),
    to: cut(index + 1),
  }));
};

export type MissedPatch = StepSpan & {
  side: number;
  steps: readonly MissedStep[];
  weight: number;
};

export const listPatches = (
  phrase: SungPhrase,
  pair: PitchPair,
): MissedPatch[] => {
  const { stepSeconds } = pair;
  const missed = listMissedSteps(phrase, pair);
  const kinds = Array.from({ length: phrase.to - phrase.from }, (_, index) =>
    getKind(missed.at(index)),
  );
  return joinEvenly(kinds, {
    rest: 0,
    restSteps: holeSeconds / stepSeconds,
    shortestSteps: leastSeconds / stepSeconds,
  })
    .filter((stretch) => stretch.kind !== 0)
    .flatMap((stretch) =>
      cutLong(stretch, longestSeconds / stepSeconds).map((part) => ({
        from: phrase.from + phrase.steadySteps + part.from,
        to: phrase.from + phrase.steadySteps + part.to,
        side: Math.sign(stretch.kind),
        steps: missed
          .slice(part.from, part.to)
          .filter((step) => step !== undefined),
      })),
    )
    .filter((patch) => patch.steps.length * stepSeconds >= leastSeconds)
    .map((patch) => ({
      ...patch,
      weight: stepSeconds * weighSteps(patch.steps),
    }));
};
