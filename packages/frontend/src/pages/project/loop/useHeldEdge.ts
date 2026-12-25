import { useCallback, useSyncExternalStore } from 'react';
import { type PieceEdge } from '../piece/pieceModel.js';
import { type LoopOverview } from './loopOverview.js';

export const useHeldEdge = (
  overview: LoopOverview | undefined,
): PieceEdge | undefined => {
  const subscribe = useCallback(
    (listener: () => void) =>
      overview?.subscribe(listener) ?? (() => undefined),
    [overview],
  );
  return useSyncExternalStore(subscribe, () => overview?.getHeldEdge());
};
