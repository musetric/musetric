export type TakeValues = {
  octave: number;
  gainDb: number;
  movedFrames: number;
};

export type TakeChange = Partial<TakeValues>;

export type TakeChangeOutcome =
  { status: 'changed'; before: TakeChange } | { status: 'missing' | 'failed' };

export const valuesUnder = (
  take: TakeValues,
  change: TakeChange,
): TakeChange => ({
  ...(change.octave !== undefined && { octave: take.octave }),
  ...(change.gainDb !== undefined && { gainDb: take.gainDb }),
  ...(change.movedFrames !== undefined && { movedFrames: take.movedFrames }),
});

export const changeTake = <Take extends TakeValues & { correctionDb: number }>(
  take: Take,
  change: TakeChange,
): Take => {
  const {
    octave = take.octave,
    gainDb = take.gainDb,
    movedFrames = take.movedFrames,
  } = change;
  const correctionDb = take.correctionDb + gainDb - take.gainDb;
  return { ...take, octave, gainDb, movedFrames, correctionDb };
};

export const changePiece = <
  Piece extends TakeValues & { correctionDb: number; songStartFrame: number },
>(
  piece: Piece,
  change: TakeChange,
): Piece => {
  const changed = changeTake(piece, change);
  const songStartFrame =
    piece.songStartFrame + changed.movedFrames - piece.movedFrames;
  return { ...changed, songStartFrame };
};
