import { runUpSeconds } from '../count/runUp.js';
import {
  findPieceView,
  mixPieceViews,
  type PieceView,
  type Span,
} from './pieceView.js';

const glideMs = 420;

export const crossingSeconds = 0.4;

const startOpacity = 0.95;
const passedStartOpacity = 0.4;

const clampShare = (share: number) => Math.min(1, Math.max(0, share));

const ease = (share: number) => share * share * (3 - 2 * share);

const mix = (from: number, to: number, share: number) =>
  from + (to - from) * share;

export type PieceClock = {
  piece: Span;
  sung: boolean;
  running: boolean;
  still: boolean;
  seconds: number;
  width: number;
  nowMs: number;
};

type Marks = {
  view: PieceView;
  count: number;
  start: number;
};

const findMarks = (clock: PieceClock, sungTo: number | undefined): Marks => {
  const { piece } = clock;
  const view = findPieceView({ ...clock, sungTo });
  if (sungTo === undefined) {
    return { view, count: 0, start: 0 };
  }
  const crossed = clampShare((sungTo - piece.from) / crossingSeconds);
  return {
    view,
    count: 1,
    start: mix(startOpacity, passedStartOpacity, crossed),
  };
};

export type ShownPiece = Marks & {
  seconds: number;
  gliding: boolean;
};

export type PieceMotion = {
  move: (clock: PieceClock) => ShownPiece;
};

export const createPieceMotion = (): PieceMotion => {
  let scene: string | undefined = undefined;
  let from: Marks | undefined = undefined;
  let shown: Marks | undefined = undefined;
  let begunMs = 0;
  let sungTo: number | undefined = undefined;
  let counted = false;

  const followSinging = (clock: PieceClock) => {
    const { piece, sung, running, seconds } = clock;
    if (!sung) {
      sungTo = undefined;
      counted = false;
      return;
    }
    sungTo ??= piece.from - runUpSeconds;
    counted ||= running && seconds < piece.from;
    if (counted && running) {
      sungTo = Math.max(sungTo, seconds);
    }
  };

  return {
    move: (clock) => {
      const { piece, sung, still, nowMs } = clock;
      followSinging(clock);
      const marks = findMarks(clock, sungTo);
      const next = `${sung} ${still} ${piece.from}`;
      if (scene !== next) {
        scene = next;
        from = shown;
        begunMs = nowMs;
      }
      const share =
        still || !from ? 1 : clampShare((nowMs - begunMs) / glideMs);
      if (from && share < 1) {
        const eased = ease(share);
        shown = {
          view: mixPieceViews(from.view, marks.view, eased),
          count: mix(from.count, marks.count, eased),
          start: mix(from.start, marks.start, eased),
        };
      } else {
        shown = marks;
      }
      return {
        ...shown,
        seconds: sungTo ?? clock.seconds,
        gliding: share < 1,
      };
    },
  };
};
