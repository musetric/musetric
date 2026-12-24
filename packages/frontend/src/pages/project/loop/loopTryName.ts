import { type EngineState, type LoopTry } from '@musetric/engine';

export const getChosenTry = (
  state: Pick<EngineState, 'loopTries' | 'loopSelectedTryId'>,
): LoopTry | undefined =>
  state.loopTries.find((item) => item.id === state.loopSelectedTryId);

export const getTryName = (item: LoopTry): string =>
  item.tempoRatio === 1
    ? String(item.number)
    : `${item.number} · ${item.tempoRatio.toFixed(2)}x`;
