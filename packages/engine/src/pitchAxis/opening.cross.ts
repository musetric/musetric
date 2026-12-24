import { getSpanSize, type PitchSpan } from '@musetric/spectrogram';

const openSeconds = 0.45;
const closeSeconds = 1.1;
const settledTurns = 10;

export type EdgeMotion = {
  from: number;
  velocity: number;
  to: number;
  startedAt: number;
  easeSeconds: number;
};

type EdgeState = Pick<EdgeMotion, 'from' | 'velocity'>;

const closedEdge: EdgeState = { from: 0, velocity: 0 };

const countTurns = (edge: EdgeMotion, epochMs: number): number =>
  (2 * Math.max(0, epochMs - edge.startedAt)) / 1000 / edge.easeSeconds;

const readEdge = (edge: EdgeMotion, epochMs: number): EdgeState => {
  const turns = countTurns(edge, epochMs);
  if (turns >= settledTurns) {
    return { from: edge.to, velocity: 0 };
  }
  const rate = 2 / edge.easeSeconds;
  const left = edge.from - edge.to;
  const push = edge.velocity / rate + left;
  const fading = Math.exp(-turns);
  return {
    from: edge.to + (left + push * turns) * fading,
    velocity: rate * (push - left - push * turns) * fading,
  };
};

const moveEdge = (
  edge: EdgeMotion | undefined,
  to: number,
  epochMs: number,
): EdgeMotion => {
  if (edge?.to === to) {
    return edge;
  }
  const now = edge ? readEdge(edge, epochMs) : closedEdge;
  return {
    ...now,
    to,
    startedAt: epochMs,
    easeSeconds: to > now.from ? openSeconds : closeSeconds,
  };
};

export type PitchOpening = {
  low: EdgeMotion;
  high: EdgeMotion;
};

export type PitchReach = {
  low: number;
  high: number;
};

export const movePitchOpening = (
  opening: PitchOpening | undefined,
  reach: PitchReach,
  epochMs: number,
): PitchOpening => ({
  low: moveEdge(opening?.low, reach.low, epochMs),
  high: moveEdge(opening?.high, reach.high, epochMs),
});

export const isPitchOpeningMoving = (
  opening: PitchOpening | undefined,
  epochMs: number,
): boolean =>
  opening !== undefined &&
  (countTurns(opening.low, epochMs) < settledTurns ||
    countTurns(opening.high, epochMs) < settledTurns);

export const readPitchReach = (
  opening: PitchOpening,
  epochMs: number,
): PitchReach => ({
  low: Math.max(0, readEdge(opening.low, epochMs).from),
  high: Math.max(0, readEdge(opening.high, epochMs).from),
});

export const openPitchSpan = (
  span: PitchSpan,
  reach: PitchReach,
  mostSize: number,
): PitchSpan => {
  const wanted = reach.low + reach.high;
  if (wanted === 0) {
    return span;
  }
  const share = Math.min(1, Math.max(0, mostSize - getSpanSize(span)) / wanted);
  return {
    low: span.low - share * reach.low,
    high: span.high + share * reach.high,
  };
};
