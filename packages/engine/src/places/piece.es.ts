import { type SongSpan } from './coverage.es.js';
import {
  type HeardStretch,
  listPieceCuts,
  type PieceSign,
} from './pieceCuts.es.js';

const leastSeconds = 1;
const goodSeconds = 2;
const mostAddedSeconds = 1.5;
const lookSeconds = 0.7;
const airSeconds = 0.3;
const mostAirSeconds = 0.5;
const edgeSlackSeconds = 0.08;
const farPrice = 2;
const shortPrice = 3;
const restPrice = 3;
const tooShortPrice = 10;
const noSignPrice = 2;
const songEdgeWeight = 4;

export const getPieceStretch = (place: SongSpan, duration: number) => ({
  start: Math.max(0, place.start - mostAddedSeconds - lookSeconds),
  end: Math.min(duration, place.end + mostAddedSeconds + lookSeconds),
});

export type PieceEdge = {
  sung: number;
  rest: number;
  weight: number;
  signs: readonly PieceSign[];
};

type SungStretch = HeardStretch & { duration: number };

const listEdges = (place: SongSpan, stretch: SungStretch) => {
  const cuts = listPieceCuts(stretch);
  const none = { rest: 0, weight: -noSignPrice, signs: [] };
  const songEdge = { rest: 0, weight: songEdgeWeight, signs: [] };
  const toEdge = (sung: number, cut: (typeof cuts)[number]): PieceEdge => ({
    sung,
    rest: cut.end - cut.start,
    weight: cut.weight,
    signs: cut.signs,
  });
  const froms: PieceEdge[] = [
    { ...none, sung: place.start },
    ...cuts.map((cut) => toEdge(cut.end, cut)),
    ...(stretch.start === 0 ? [{ ...songEdge, sung: 0 }] : []),
  ];
  const tos: PieceEdge[] = [
    { ...none, sung: place.end },
    ...cuts.map((cut) => toEdge(cut.start, cut)),
    ...(stretch.end === stretch.duration
      ? [{ ...songEdge, sung: stretch.duration }]
      : []),
  ];
  return {
    froms: froms.filter((edge) => edge.sung <= place.start + edgeSlackSeconds),
    tos: tos.filter((edge) => edge.sung >= place.end - edgeSlackSeconds),
  };
};

export type PieceEdges = {
  from: PieceEdge;
  to: PieceEdge;
};

const addAir = (edges: PieceEdges): SongSpan => {
  const { from, to } = edges;
  const missing = Math.max(0, goodSeconds - (to.sung - from.sung)) / 2;
  const air = Math.min(mostAirSeconds, Math.max(airSeconds, missing));
  return {
    start: from.sung - Math.min(from.rest, air),
    end: to.sung + Math.min(to.rest, air),
  };
};

export const findPieceEdges = (
  place: SongSpan,
  stretch: SungStretch,
): PieceEdges => {
  const { froms, tos } = listEdges(place, stretch);
  const rests = [...froms, ...tos].filter((edge) => edge.rest > 0);
  let best: PieceEdges = { from: froms[0], to: tos[0] };
  let least = Infinity;
  for (const from of froms) {
    for (const to of tos) {
      const added = place.start - from.sung + to.sung - place.end;
      const crossed = rests.filter(
        (rest) => rest.sung > from.sung && rest.sung < to.sung,
      );
      const piece = addAir({ from, to });
      const cost =
        farPrice * added +
        shortPrice * Math.max(0, goodSeconds - (to.sung - from.sung)) +
        restPrice * crossed.length +
        (piece.end - piece.start < leastSeconds ? tooShortPrice : 0) -
        from.weight -
        to.weight;
      if (added <= mostAddedSeconds && cost < least) {
        least = cost;
        best = { from, to };
      }
    }
  }
  return best;
};

export const findPiece = (place: SongSpan, stretch: SungStretch): SongSpan =>
  addAir(findPieceEdges(place, stretch));
