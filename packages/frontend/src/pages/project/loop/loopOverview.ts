import { type api } from '@musetric/api';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { engine } from '../../../engine/engine.js';
import { getSongFrames } from '../../../engine/enginePosition.js';
import { playHaptic } from '../haptics.js';
import {
  type PieceEdge,
  type PieceModel,
  type PieceSpan,
} from '../piece/pieceModel.js';
import { loopPiece, moveLoopEdge, playLoopEdge } from './loopPiece.js';
import {
  findLineBeyond,
  findLoopStop,
  getLoopStops,
  type LoopStops,
} from './loopStops.js';
import { loopView } from './loopView.js';

const settleMilliseconds = 420;
const lineMilliseconds = 260;
const lineRestMilliseconds = 640;
const leastLineRestMilliseconds = 140;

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

const getLineRest = (strength: number): number => {
  const haste = Math.min(1, Math.max(0, strength - 1));
  return (
    lineRestMilliseconds +
    haste * (leastLineRestMilliseconds - lineRestMilliseconds)
  );
};

const easeOut = (share: number) => 1 - (1 - share) ** 3;

export type LoopOverviewOptions = {
  area: HTMLElement;
  side: number;
  fromSong?: boolean;
};

export type LoopOverview = PieceModel & {
  getHeldEdge: () => PieceEdge | undefined;
  setSubtitle: (subtitle: readonly api.subtitle.Segment[]) => void;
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

type LineStep = {
  left: number;
  line: number;
  from: PieceSpan;
  to: PieceSpan;
  started: number;
};

export const createLoopOverview = (
  options: LoopOverviewOptions,
): LoopOverview => {
  const { area, side } = options;
  const songOpen = engine.store.get().frameCount !== undefined;
  const fromSong = songOpen && options.fromSong;
  const listeners = new Set<() => void>();
  let width = area.clientWidth;
  let held: PieceSpan | undefined = undefined;
  let heldEdge: PieceEdge | undefined = undefined;
  let heldRatio = 0;
  let stops: Record<PieceEdge, LoopStops> | undefined = undefined;
  let stoppedAt: number | undefined = undefined;
  let lineStep: LineStep | undefined = undefined;
  let subtitle: readonly api.subtitle.Segment[] = [];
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
      const share = easeOut(passed / settleMilliseconds);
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
    heldEdge = undefined;
    stoppedAt = undefined;
    lineStep = undefined;
    settle();
  };

  const getGlide = () => {
    const passed = lineStep ? performance.now() - lineStep.started : Infinity;
    return easeOut(Math.min(1, passed / lineMilliseconds));
  };

  const landOnLine = (edge: PieceEdge) => {
    const glide = getGlide();
    if (lineStep && glide < 1) {
      moveLoopEdge(edge, glide < 0.5 ? lineStep.left : lineStep.line);
    }
  };

  const stopAt = (edge: PieceEdge, position: number): number => {
    const { view } = seen;
    const stop =
      stops && getGlide() === 1
        ? findLoopStop(stops[edge], position, (view.to - view.from) / width)
        : undefined;
    if (stop && stop.position !== stoppedAt) {
      playHaptic(stop.kind === 'line' ? 'detent' : 'tick');
    }
    stoppedAt = stop?.position;
    return stop?.position ?? position;
  };

  const startLineStep = (edge: PieceEdge, view: PieceSpan) => {
    const edgeNow = view.from + heldRatio * (view.to - view.from);
    const line =
      stops &&
      findLineBeyond(stops[edge], edge, edgeNow, engine.opened.sampleRate);
    if (line === undefined) {
      return false;
    }
    lineStep = {
      left: edgeNow,
      line,
      from: view,
      to:
        edge === 'to'
          ? { ...view, to: view.from + (line - view.from) / heldRatio }
          : { ...view, from: view.to - (view.to - line) / (1 - heldRatio) },
      started: performance.now(),
    };
    return true;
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
    getHeldEdge: () => heldEdge,
    setSubtitle: (next) => {
      subtitle = next;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    holdEdge: () => {
      const timing = {
        ...engine.store.get(),
        sampleRate: engine.opened.sampleRate,
      };
      stops = {
        from: getLoopStops(subtitle, 'from', timing),
        to: getLoopStops(subtitle, 'to', timing),
      };
      held = seen.view;
      settling = undefined;
      draw();
    },
    moveEdge: (edge, position) => {
      const { view } = seen;
      heldRatio = (position - view.from) / (view.to - view.from);
      if (heldEdge !== edge) {
        heldEdge = edge;
        draw();
      }
      const moved = moveLoopEdge(edge, stopAt(edge, position));
      loopView.lookAt(edge, moved.position);
      return moved;
    },
    pushView: (edge, share, strength) => {
      if (!held) {
        return;
      }
      if (lineStep) {
        const { from, to, started } = lineStep;
        const passed = performance.now() - started;
        if (passed < lineMilliseconds + getLineRest(strength)) {
          held = mixSpans(from, to, getGlide());
          draw();
          return;
        }
        lineStep = undefined;
      }
      if (startLineStep(edge, held)) {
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
      landOnLine(edge);
      letGo();
      playLoopEdge(edge);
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
