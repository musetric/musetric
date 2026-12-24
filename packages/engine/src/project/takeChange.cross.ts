export type TakeValues = { octave: number; gainDb: number };

export type TakeChangeOutcome =
  { status: 'changed'; before: TakeValues } | { status: 'missing' | 'failed' };

export const valuesOf = (take: TakeValues): TakeValues => ({
  octave: take.octave,
  gainDb: take.gainDb,
});

export type TakeChange = Partial<TakeValues>;

export const changeTake = <Take extends TakeValues & { correctionDb: number }>(
  take: Take,
  change: TakeChange,
): Take => {
  const { octave, gainDb } = { ...valuesOf(take), ...change };
  const correctionDb = take.correctionDb + gainDb - take.gainDb;
  return { ...take, octave, gainDb, correctionDb };
};
