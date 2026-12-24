export type TakeValues = { octave: number; gainDb: number };

export type TakeChange = Partial<TakeValues>;

export type TakeChangeOutcome =
  { status: 'changed'; before: TakeValues } | { status: 'missing' | 'failed' };

export const valuesOf = (take: TakeValues): TakeValues => ({
  octave: take.octave,
  gainDb: take.gainDb,
});
