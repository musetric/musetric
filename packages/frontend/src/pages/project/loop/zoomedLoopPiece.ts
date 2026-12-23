import { isLoopFixed } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { type PieceModel, type PieceSpan } from '../piece/pieceModel.js';
import { loopPiece } from './loopPiece.js';
import { loopView } from './loopView.js';

const zoomMilliseconds = 420;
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

const getSong = (): PieceSpan => ({
  from: 0,
  to: engine.store.get().frameCount ?? 0,
});

export type ZoomedLoopPiece = PieceModel & {
  dispose: () => void;
};

export const createZoomedLoopPiece = (
  area: HTMLElement,
  opened: boolean,
): ZoomedLoopPiece => {
  const listeners = new Set<() => void>();
  let zoomFrom: PieceSpan | undefined = undefined;
  let zoomStarted = 0;
  let animation: number | undefined = undefined;

  const getAim = (): PieceSpan => {
    const piece = loopPiece.getPiece();
    if (!piece) {
      return getSong();
    }
    return isLoopFixed(engine.store.get()) && !loopView.isRunning()
      ? getFixedView(piece, area.clientWidth)
      : loopPiece.getView();
  };

  let seen = getAim();

  const getZoomShare = () =>
    Math.min(1, (performance.now() - zoomStarted) / zoomMilliseconds);

  const step = () => {
    if (getZoomShare() < 1) {
      animation = requestAnimationFrame(step);
    } else {
      animation = undefined;
      zoomFrom = undefined;
    }
    for (const listener of listeners) {
      listener();
    }
  };

  const zoom = (from: PieceSpan) => {
    zoomFrom = from;
    zoomStarted = performance.now();
    animation ??= requestAnimationFrame(step);
  };

  if (opened) {
    zoom(getSong());
  }
  const unsubscribeLoop = engine.store.subscribe(
    (state) => state.range !== undefined,
    () => {
      zoom(seen);
    },
  );

  return {
    ...loopPiece,
    getView: () => {
      const aim = getAim();
      seen = zoomFrom
        ? mixSpans(zoomFrom, aim, 1 - (1 - getZoomShare()) ** 3)
        : aim;
      return seen;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      const unsubscribes = [
        loopPiece.subscribe(listener),
        engine.store.subscribe(isLoopFixed, listener),
        engine.store.subscribe((state) => state.frameCount, listener),
      ];
      return () => {
        listeners.delete(listener);
        for (const unsubscribe of unsubscribes) {
          unsubscribe();
        }
      };
    },
    dispose: () => {
      unsubscribeLoop();
      if (animation !== undefined) {
        cancelAnimationFrame(animation);
      }
    },
  };
};
