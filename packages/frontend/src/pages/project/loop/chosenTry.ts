import { type EngineState } from '@musetric/engine';

export const getChosenTryNumber = (
  state: Pick<EngineState, 'loopTries' | 'loopSelectedTryId'>,
): number | undefined =>
  state.loopTries.find((item) => item.id === state.loopSelectedTryId)?.number;
