import { subscribeResizeObserver } from '@musetric/utils/dom';
import { engine } from '../../../engine/engine.js';
import { getSongFrames } from '../../../engine/enginePosition.js';
import {
  type PieceEdge,
  type PieceModel,
  type PieceSpan,
} from '../piece/pieceModel.js';
import { loopPiece, moveLoopEdge, playLoopEdge } from './loopPiece.js';
import { loopView } from './loopView.js';

const settleMilliseconds = 420;

const mixSpans = (
  from: PieceSpan,
  to: PieceSpan,
  share: number,
): PieceSpan => ({
  from: from.from + (to.from - from.from) * share,
  to: from.to + (to.to - from.to) * share,
});

const addSides = (piece: PieceSpan, width: number, side: number): PieceSpan => {
  const room =
    ((piece.to - piece.from) * side) / Math.max(side, width - 2 * side);
  return { from: piece.from - room, to: piece.to + room };
};

const getSong = (): PieceSpan => ({
  from: 0,
  to: getSongFrames(engine.store.get()),
});

export type LoopOverviewMoves = {
  moveEdge: PieceModel['moveEdge'];
  playEdge: (edge: PieceEdge) => void;
};

const loopMoves: LoopOverviewMoves = {
  moveEdge: (edge, position) => {
    const moved = moveLoopEdge(edge, position);
    loopView.lookAt(edge, moved.position);
    return moved;
  },
  playEdge: playLoopEdge,
};

export type LoopOverviewOptions = {
  area: HTMLElement;
  side: number;
  fromSong?: boolean;
  moves?: LoopOverviewMoves;
};

export type LoopOverview = PieceModel & {
  dispose: () => void;
};

type Seen = {
  view: PieceSpan;
  piece?: PieceSpan;
};

type Settling = {
  from: Seen;
  started: number;
};

export const createLoopOverview = (
  options: LoopOverviewOptions,
): LoopOverview => {
  const { area, side, moves = loopMoves } = options;
  const songOpen = engine.store.get().frameCount !== undefined;
  const fromSong = songOpen && options.fromSong;
  const listeners = new Set<() => void>();
  let width = area.clientWidth;
  let held: PieceSpan | undefined = undefined;
  let settling: Settling | undefined = undefined;
  let animation: number | undefined = undefined;

  const getAim = (): Seen => {
    const piece = loopPiece.getPiece();
    return piece
      ? { piece, view: held ?? addSides(piece, width, side) }
      : { view: getSong() };
  };

  let seen: Seen = fromSong ? { view: getSong() } : getAim();

  const draw = () => {
    const aim = getAim();
    const passed = settling ? performance.now() - settling.started : Infinity;
    if (settling && passed < settleMilliseconds) {
      const { from } = settling;
      const share = 1 - (1 - passed / settleMilliseconds) ** 3;
      seen = {
        view: mixSpans(from.view, aim.view, share),
        piece:
          from.piece && aim.piece
            ? mixSpans(from.piece, aim.piece, share)
            : aim.piece,
      };
    } else {
      seen = aim;
      settling = undefined;
    }
    for (const listener of listeners) {
      listener();
    }
  };

  const step = () => {
    draw();
    animation = settling ? requestAnimationFrame(step) : undefined;
  };

  const settle = () => {
    settling = { from: seen, started: performance.now() };
    animation ??= requestAnimationFrame(step);
  };

  const letGo = () => {
    held = undefined;
    settle();
  };

  if (fromSong) {
    settle();
  }
  const unsubscribes = [
    engine.store.subscribe(
      (state) => state.range,
      () => {
        if (held) {
          draw();
        } else {
          settle();
        }
      },
    ),
    engine.store.subscribe(getSongFrames, draw),
    subscribeResizeObserver(area, () => {
      width = area.clientWidth;
      draw();
    }),
  ];

  return {
    getPiece: () => seen.piece,
    getView: () => seen.view,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    holdEdge: () => {
      held = seen.view;
      settling = undefined;
      draw();
    },
    moveEdge: moves.moveEdge,
    pushView: (edge, share) => {
      if (!held) {
        return;
      }
      const length = held.to - held.from;
      const added = Math.max(
        0,
        Math.min(getSong().to - length, length * share),
      );
      held =
        edge === 'to'
          ? { ...held, to: held.to + added }
          : { ...held, from: held.from - added };
      draw();
    },
    dropEdge: (edge) => {
      letGo();
      moves.playEdge(edge);
    },
    leaveEdge: letGo,
    dispose: () => {
      for (const unsubscribe of unsubscribes) {
        unsubscribe();
      }
      if (animation !== undefined) {
        cancelAnimationFrame(animation);
      }
    },
  };
};
