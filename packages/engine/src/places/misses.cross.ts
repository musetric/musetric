import { listPatches, type MissedPatch } from './patches.cross.js';
import { type SungPhrase } from './phrases.es.js';
import { type PitchPair, type StepSpan } from './pitch.es.js';
import { type MissRun } from './runs.es.js';

const joinSeconds = 0.3;
const mostNearSeconds = 0.1;
const leastWeight = 0.08;

const countSung = (span: StepSpan, phrase: SungPhrase, pair: PitchPair) => {
  let count = 0;
  for (let { from: step } = span; step < span.to; step += 1) {
    const both = pair.recording[step] && pair.lead[step - phrase.steadySteps];
    count += both ? 1 : 0;
  }
  return count;
};

export type SeenMiss = StepSpan & {
  patches: MissedPatch[];
  late?: MissRun;
};

export const listMisses = (
  phrase: SungPhrase,
  lateRuns: readonly MissRun[],
  pair: PitchPair,
): SeenMiss[] => {
  const isOnePitch = (last: SeenMiss, patch: MissedPatch) => {
    const between = { from: last.to, to: patch.from };
    return (
      last.patches[0].side === patch.side &&
      (between.to - between.from) * pair.stepSeconds <= joinSeconds &&
      countSung(between, phrase, pair) * pair.stepSeconds <= mostNearSeconds
    );
  };
  const misses: SeenMiss[] = [];
  for (const patch of listPatches(phrase, pair)) {
    const middle = (patch.from + patch.to) / 2 - phrase.steadySteps;
    const late = lateRuns.find((run) => middle >= run.from && middle < run.to);
    const last = misses.at(-1);
    if (last && last.late === late && (late || isOnePitch(last, patch))) {
      last.patches.push(patch);
      last.to = patch.to;
    } else {
      misses.push({ from: patch.from, to: patch.to, patches: [patch], late });
    }
  }
  return misses.filter(
    (miss) =>
      miss.patches.reduce((sum, patch) => sum + patch.weight, 0) >= leastWeight,
  );
};
