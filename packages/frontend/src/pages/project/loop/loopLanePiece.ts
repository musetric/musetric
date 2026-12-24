import { isLoopFixed } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { type PieceModel, type PieceSpan } from '../piece/pieceModel.js';
import { loopPiece } from './loopPiece.js';
import { loopView } from './loopView.js';

const openMilliseconds = 420;
const fixedSide = 32;

const mixSpans = (
  from: PieceSpan,
  to: PieceSpan,
  share: number,
): PieceSpan => ({
  from: from.from + (to.from - from.from) * share,
  to: from.to + (to.to - from.to) * share,
});

const getFixedView = (piece: PieceSpan, width: number): PieceSpan => {
  const side =
    ((piece.to - piece.from) * fixedSide) / Math.max(1, width - fixedSide * 2);
  return { from: piece.from - side, to: piece.to + side };
};

export type LoopLanePiece = PieceModel & {
  dispose: () => void;
};

export const createLoopLanePiece = (lane: HTMLElement): LoopLanePiece => {
  const listeners = new Set<() => void>();
  const opened = performance.now();
  let animation: number | undefined = undefined;

  const getOpenShare = () =>
    Math.min(1, (performance.now() - opened) / openMilliseconds);

  const open = () => {
    animation = getOpenShare() < 1 ? requestAnimationFrame(open) : undefined;
    for (const listener of listeners) {
      listener();
    }
  };
  animation = requestAnimationFrame(open);

  const getOwnView = (): PieceSpan => {
    const piece = loopPiece.getPiece();
    return piece && isLoopFixed(engine.store.get()) && !loopView.isRunning()
      ? getFixedView(piece, lane.clientWidth)
      : loopPiece.getView();
  };

  return {
    ...loopPiece,
    getView: () => {
      const { frameCount = 0 } = engine.store.get();
      const share = 1 - (1 - getOpenShare()) ** 3;
      return share < 1
        ? mixSpans({ from: 0, to: frameCount }, getOwnView(), share)
        : getOwnView();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      const unsubscribes = [
        loopPiece.subscribe(listener),
        engine.store.subscribe(isLoopFixed, listener),
      ];
      return () => {
        listeners.delete(listener);
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
      };
    },
    dispose: () => {
      if (animation !== undefined) {
        cancelAnimationFrame(animation);
      }
    },
  };
};
