import { describe, expect, it } from 'vitest';
import { type Place } from '../place.js';
import {
  enterPlaces,
  isNothingToSingAgain,
  leavePlace,
  type PlaceWalk,
  pullPlace,
  stepPlaces,
} from '../placeWalk.js';

const createPlace = (phraseIndex: number): Place => ({
  phraseIndex,
  start: 10 * phraseIndex,
  end: 10 * phraseIndex + 2,
  piece: { start: 10 * phraseIndex - 1, end: 10 * phraseIndex + 3 },
  lowCents: 5000,
  highCents: 5200,
  cents: 200,
  lateSeconds: 0,
  kind: 'pitch',
  weight: 1,
});

const [worst, second, third] = [4, 1, 7].map(createPlace);
const all = [worst, second, third];

const open = (places: Place[], placeWalk?: PlaceWalk) => ({
  places,
  placeWalk,
  placesJudgedSeconds: 30,
});

const readPhrase = (walk: PlaceWalk | undefined) =>
  walk?.visited[walk.at].phraseIndex;

const goOn = (count: number, places = all) =>
  Array.from({ length: count }).reduce<PlaceWalk | undefined>(
    (walk) => stepPlaces(open(places, walk), 1),
    enterPlaces(open(places)),
  );

const toRange = (start: number, end: number) => ({
  fromFrame: 48_000 * start,
  toFrame: 48_000 * end,
});

describe('The walk over the places', () => {
  it('begins at the worst and goes on to the next worst', () => {
    expect([0, 1, 2].map((count) => readPhrase(goOn(count)))).toEqual([
      4, 1, 7,
    ]);
    expect(stepPlaces(open(all), 1)).toBeUndefined();
  });

  it('offers the worst that is still off after the last one', () => {
    expect(readPhrase(goOn(3))).toBe(4);
    expect(readPhrase(goOn(1, [worst]))).toBeUndefined();
  });

  it('goes back the way one came and forward again', () => {
    const back = stepPlaces(open(all, goOn(2)), -1);

    expect(readPhrase(back)).toBe(1);
    expect(readPhrase(stepPlaces(open(all, back), 1))).toBe(7);
    expect(stepPlaces(open(all, goOn(0)), -1)).toBeUndefined();
  });

  it('passes over a place that has been sung well', () => {
    expect(readPhrase(stepPlaces(open([third], goOn(0)), 1))).toBe(7);
  });

  it('goes on from the place one left, and the word goes back to it', () => {
    const left = leavePlace(goOn(1));

    expect(left?.here).toBe(false);
    expect(readPhrase(stepPlaces(open(all, left), 1))).toBe(7);
    expect(readPhrase(stepPlaces(open(all, left), -1))).toBe(4);
    expect(enterPlaces(open(all, left))).toEqual(goOn(1));
  });

  it('keeps an edge one has pulled, and is left when the place is out', () => {
    const before = toRange(39, 43);
    const pulled = pullPlace(goOn(0), { before, range: toRange(38, 43) });
    const back = stepPlaces(open(all, stepPlaces(open(all, pulled), 1)), -1);

    expect(back?.visited[0].piece).toEqual({ start: 38, end: 43 });
    expect(pullPlace(goOn(0), { before, range: toRange(42.5, 43) })).toEqual(
      leavePlace(goOn(0)),
    );
  });

  it('is left with its own piece when another range is chosen', () => {
    const before = toRange(39, 43);

    expect(pullPlace(goOn(0), { before, range: toRange(35, 47) })).toEqual(
      leavePlace(goOn(0)),
    );
  });

  it('goes back to the place one left when nothing is left to sing', () => {
    expect(enterPlaces(open([], leavePlace(goOn(1))))).toEqual(goOn(1));
  });

  it('ends when nothing is left, which is said from 8 s on', () => {
    const none = open([], goOn(1));

    expect(stepPlaces(none, 1)).toBeUndefined();
    expect(stepPlaces(none, -1)).toBeUndefined();
    expect(enterPlaces(open([]))).toBeUndefined();
    expect(isNothingToSingAgain(none)).toBe(true);
    expect(isNothingToSingAgain({ ...none, placesJudgedSeconds: 7 })).toBe(
      false,
    );
    expect(isNothingToSingAgain({ ...none, places: undefined })).toBe(false);
  });
});
