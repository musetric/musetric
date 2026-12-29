import { type SongSpan } from './coverage.es.js';
import { type SeenMiss } from './misses.cross.js';
import { type PitchPair, type StepSpan } from './pitch.es.js';
import {
  listSeenSteps,
  type StepCloseness,
  type VoiceCloseness,
} from './seenSteps.cross.js';
import { joinEvenly, joinSteps } from './stretches.es.js';

export const breathSeconds = 0.15;
const shortestSeconds = 0.3;

const evenOut = (
  steps: readonly StepCloseness[],
  stepSeconds: number,
): StepCloseness[] =>
  joinEvenly<StepCloseness>(steps, {
    rest: 'silent',
    restSteps: breathSeconds / stepSeconds,
    shortestSteps: shortestSeconds / stepSeconds,
  }).flatMap((stretch) =>
    Array.from({ length: stretch.to - stretch.from }, () => stretch.kind),
  );

const calmDown = (closeness: StepCloseness): StepCloseness => {
  if (closeness === 'far') {
    return 'off';
  }
  return closeness === 'alone' ? 'silent' : closeness;
};

export type VoiceStretch = SongSpan & { closeness: VoiceCloseness };

export const listVoiceStretches = (
  pair: PitchPair,
  span: StepSpan,
  misses: readonly SeenMiss[],
): VoiceStretch[] => {
  const { stepSeconds } = pair;
  const even = evenOut(
    listSeenSteps(pair, span).map((step) => step.closeness),
    stepSeconds,
  );
  const told = evenOut(even.map(calmDown), stepSeconds);
  for (const miss of misses) {
    for (const missed of miss.patches.flatMap((patch) => patch.steps)) {
      told[missed.step - span.from] = missed.closeness;
    }
    for (let { from: step } = miss; step < miss.to; step += 1) {
      const at = step - span.from;
      told[at] = even[at] === 'far' ? 'far' : told[at];
    }
  }
  return joinSteps(told).flatMap((stretch) => {
    const { kind: closeness } = stretch;
    return closeness === 'silent' || closeness === 'alone'
      ? []
      : [
          {
            start: (span.from + stretch.from) * stepSeconds,
            end: (span.from + stretch.to) * stepSeconds,
            closeness,
          },
        ];
  });
};
