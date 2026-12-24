export type TakeValues = { octave: number; gainDb: number };

export type TakeChange = Partial<TakeValues>;

export type TakeChangeOutcome =
  { status: 'changed'; before: TakeChange } | { status: 'missing' | 'failed' };

export const valuesUnder = (
  take: TakeValues,
  change: TakeChange,
): TakeChange => ({
  ...(change.octave !== undefined && { octave: take.octave }),
  ...(change.gainDb !== undefined && { gainDb: take.gainDb }),
});

export const changeTake = <Take extends TakeValues & { correctionDb: number }>(
  take: Take,
  change: TakeChange,
): Take => {
  const { octave = take.octave, gainDb = take.gainDb } = change;
  const correctionDb = take.correctionDb + gainDb - take.gainDb;
  return { ...take, octave, gainDb, correctionDb };
};
