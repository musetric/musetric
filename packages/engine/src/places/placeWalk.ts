import { defaultSampleRate } from '@musetric/utils';
import { type EngineRange } from '../protocol.cross.js';
import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import { type Place } from './place.js';

const leastJudgedSeconds = 8;

export const isSamePlace = (left: Place, right: Place): boolean =>
  left.phraseIndex === right.phraseIndex && getCommonSeconds(left, right) > 0;

export type PlaceWalk = {
  visited: Place[];
  at: number;
  here: boolean;
};

export type PlacesState = {
  places?: Place[];
  placesJudgedSeconds: number;
  placeWalk?: PlaceWalk;
};

export const isNothingToSingAgain = (
  state: Pick<PlacesState, 'places' | 'placesJudgedSeconds'>,
): boolean =>
  state.places?.length === 0 && state.placesJudgedSeconds >= leastJudgedSeconds;

export const enterPlaces = (state: PlacesState): PlaceWalk | undefined => {
  const { places = [], placeWalk } = state;
  if (placeWalk) {
    return { ...placeWalk, here: true };
  }
  const worst = places.at(0);
  return worst && { visited: [worst], at: 0, here: true };
};

const goOn = (
  places: readonly Place[],
  walk: PlaceWalk,
): PlaceWalk | undefined => {
  const { visited, at } = walk;
  if (at + 1 < visited.length) {
    return { visited, at: at + 1, here: true };
  }
  const others = places.filter((place) => !isSamePlace(place, visited[at]));
  const next =
    others.find((place) => !visited.some((been) => isSamePlace(place, been))) ??
    others.at(0);
  return next && { visited: [...visited, next], at: at + 1, here: true };
};

export const stepPlaces = (
  state: PlacesState,
  step: 1 | -1,
): PlaceWalk | undefined => {
  const { places = [], placeWalk } = state;
  if (!placeWalk || places.length === 0) {
    return undefined;
  }
  if (step === 1) {
    return goOn(places, placeWalk);
  }
  const at = placeWalk.at - 1;
  return at < 0 ? undefined : { ...placeWalk, at, here: true };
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
  const { visited, at } = walk;
  const piece: SongSpan = {
    start: range.fromFrame / defaultSampleRate,
    end: range.toFrame / defaultSampleRate,
  };
  return getCommonSeconds(piece, visited[at]) > 0
    ? { ...walk, visited: visited.with(at, { ...visited[at], piece }) }
    : leavePlace(walk);
};
