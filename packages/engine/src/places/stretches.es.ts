import { type StepSpan } from './pitch.es.js';

const getLength = (span: StepSpan): number => span.to - span.from;

export type Stretch<Kind> = StepSpan & { kind: Kind };

const joinEqual = <Kind>(
  stretches: readonly Stretch<Kind>[],
): Stretch<Kind>[] => {
  const joined: Stretch<Kind>[] = [];
  for (const stretch of stretches) {
    const last = joined.at(-1);
    if (last?.kind === stretch.kind) {
      last.to = stretch.to;
    } else {
      joined.push({ ...stretch });
    }
  }
  return joined;
};

const holdRests = <Kind>(
  stretches: readonly Stretch<Kind>[],
  rest: Kind,
  restSteps: number,
): Stretch<Kind>[] => {
  const held = [...stretches];
  held.forEach((stretch, index) => {
    const isInside = index > 0 && index < held.length - 1;
    if (isInside && stretch.kind === rest && getLength(stretch) < restSteps) {
      held[index] = { ...stretch, kind: held[index - 1].kind };
    }
  });
  return joinEqual(held);
};

const listBeside = <Kind>(
  stretches: readonly Stretch<Kind>[],
  index: number,
  rest: Kind,
): Stretch<Kind>[] =>
  [...stretches.slice(Math.max(0, index - 1), index), stretches.at(index + 1)]
    .filter((stretch) => stretch !== undefined)
    .filter((stretch) => stretch.kind !== rest);

const absorbShort = <Kind>(
  stretches: readonly Stretch<Kind>[],
  rest: Kind,
  shortestSteps: number,
): Stretch<Kind>[] => {
  let left = [...stretches];
  const findShort = () =>
    left
      .map((stretch, index) => ({ ...stretch, index }))
      .filter(
        (stretch) =>
          stretch.kind !== rest &&
          getLength(stretch) < shortestSteps &&
          listBeside(left, stretch.index, rest).length > 0,
      )
      .toSorted((a, b) => getLength(a) - getLength(b))
      .at(0);
  let short = findShort();
  while (short) {
    const { index, ...stretch } = short;
    const [longer] = listBeside(left, index, rest).toSorted(
      (a, b) => getLength(b) - getLength(a),
    );
    left = joinEqual(left.with(index, { ...stretch, kind: longer.kind }));
    short = findShort();
  }
  return left;
};

export const joinSteps = <Kind>(kinds: readonly Kind[]): Stretch<Kind>[] =>
  joinEqual(kinds.map((kind, step) => ({ from: step, to: step + 1, kind })));

export type EvenRule<Kind> = {
  rest: Kind;
  restSteps: number;
  shortestSteps: number;
};

export const joinEvenly = <Kind>(
  kinds: readonly Kind[],
  rule: EvenRule<Kind>,
): Stretch<Kind>[] => {
  const { rest, restSteps, shortestSteps } = rule;
  return absorbShort(
    holdRests(joinSteps(kinds), rest, restSteps),
    rest,
    shortestSteps,
  );
};
