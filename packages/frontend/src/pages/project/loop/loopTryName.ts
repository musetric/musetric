import { type EngineState, type LoopTry } from '@musetric/engine';
import { type TFunction } from 'i18next';

export const getChosenTry = (
  state: Pick<EngineState, 'loopTries' | 'loopSelectedTryId'>,
): LoopTry | undefined =>
  state.loopTries.find((item) => item.id === state.loopSelectedTryId);

export const getTryName = (t: TFunction, item: LoopTry): string => {
  const name = t('pages.project.loop.try', { number: item.number });
  return item.tempoRatio === 1
    ? name
    : `${name} · ${item.tempoRatio.toFixed(2)}x`;
};
