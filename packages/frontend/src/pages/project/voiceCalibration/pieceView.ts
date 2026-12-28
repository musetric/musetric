import { runUpSeconds } from '../count/runUp.js';

const airSeconds = 0.7;
const runUpAirSeconds = 0.25;
const movingSeconds = 7;
const cursorShare = 0.38;

export type Span = {
  from: number;
  to: number;
};

export type PieceView = {
  startX: number;
  perSecond: number;
};

export type PieceMoment = {
  piece: Span;
  still: boolean;
  width: number;
  sungTo?: number;
};

export const findPieceView = (moment: PieceMoment): PieceView => {
  const { piece, still, width, sungTo } = moment;
  if (sungTo !== undefined && !still) {
    const perSecond = width / movingSeconds;
    return {
      startX: width * cursorShare - (sungTo - piece.from) * perSecond,
      perSecond,
    };
  }
  const before =
    sungTo === undefined ? airSeconds : runUpSeconds + runUpAirSeconds;
  const perSecond = width / (before + piece.to - piece.from + airSeconds);
  return { startX: before * perSecond, perSecond };
};

export const mixPieceViews = (
  from: PieceView,
  to: PieceView,
  share: number,
): PieceView => ({
  startX: from.startX + (to.startX - from.startX) * share,
  perSecond: from.perSecond * (to.perSecond / from.perSecond) ** share,
});
