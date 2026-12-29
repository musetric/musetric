import { defaultSampleRate } from '@musetric/utils';
import { type EngineRange } from '../protocol.cross.js';
import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import { type JudgedVoice } from './judgeVoice.cross.js';
import { type Place } from './place.js';
import { compareWorst } from './worstFirst.es.js';

const leastJudgedSeconds = 8;

export const isSamePlace = (left: Place, right: Place): boolean =>
  left.phraseIndex === right.phraseIndex && getCommonSeconds(left, right) > 0;

export type PlaceWalk = {
  place: Place;
  here: boolean;
  pulled: Place[];
};

export type PlacesState = {
  places?: Place[];
  placesSought: boolean;
  placesJudgedSeconds: number;
  placeWalk?: PlaceWalk;
  judgedVoice?: JudgedVoice;
};

export const isNothingToSingAgain = (
  state: Pick<PlacesState, 'places' | 'placesJudgedSeconds'>,
): boolean =>
  state.places?.length === 0 && state.placesJudgedSeconds >= leastJudgedSeconds;

export const enterPlaces = (
  state: Pick<PlacesState, 'places'>,
): PlaceWalk | undefined => {
  const worst = state.places?.at(0);
  return worst && { place: worst, here: true, pulled: [] };
};

const findBeside = (
  places: readonly Place[],
  walk: PlaceWalk,
  step: 1 | -1,
): Place | undefined => {
  const { place, here } = walk;
  const isOwn = (item: Place) => isSamePlace(item, place);
  if (step === 1) {
    return places.find((item) => !isOwn(item) && compareWorst(place, item) < 0);
  }
  return (
    (here ? undefined : places.find(isOwn)) ??
    places.findLast((item) => !isOwn(item) && compareWorst(item, place) < 0)
  );
};

export const stepPlaces = (
  state: Pick<PlacesState, 'places' | 'placeWalk'>,
  step: 1 | -1,
): PlaceWalk | undefined => {
  const { places = [], placeWalk } = state;
  const beside = placeWalk && findBeside(places, placeWalk, step);
  if (!beside) {
    return undefined;
  }
  const { pulled } = placeWalk;
  const piece = pulled.find((item) => isSamePlace(item, beside))?.piece;
  return {
    place: piece ? { ...beside, piece } : beside,
    here: true,
    pulled,
  };
};

export const leavePlace = (
  walk: PlaceWalk | undefined,
): PlaceWalk | undefined => walk && { ...walk, here: false };

export type RangeMove = {
  before?: EngineRange;
  range: EngineRange;
};

export const pullPlace = (
  walk: PlaceWalk | undefined,
  move: RangeMove,
): PlaceWalk | undefined => {
  if (!walk?.here) {
    return walk;
  }
  const { before, range } = move;
  const isPulled =
    before?.fromFrame === range.fromFrame || before?.toFrame === range.toFrame;
  if (!isPulled) {
    return leavePlace(walk);
  }
  const { place, pulled } = walk;
  const piece: SongSpan = {
    start: range.fromFrame / defaultSampleRate,
    end: range.toFrame / defaultSampleRate,
  };
  if (getCommonSeconds(piece, place) === 0) {
    return leavePlace(walk);
  }
  const own = { ...place, piece };
  const others = pulled.filter((item) => !isSamePlace(item, place));
  return { ...walk, place: own, pulled: [...others, own] };
};
