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

const createPlace = (phraseIndex: number, weight: number): Place => ({
  phraseIndex,
  start: 10 * phraseIndex,
  end: 10 * phraseIndex + 2,
  piece: { start: 10 * phraseIndex - 1, end: 10 * phraseIndex + 3 },
  lowCents: 5000,
  highCents: 5200,
  cents: 200,
  lateSeconds: 0,
  kind: 'pitch',
  weight,
});

const worst = createPlace(4, 5);
const second = createPlace(1, 3);
const mildest = createPlace(7, 1);
const all = [worst, second, mildest];

const open = (places: Place[], placeWalk?: PlaceWalk) => ({
  places,
  placeWalk,
  placesJudgedSeconds: 30,
});

const goOn = (count: number, places = all) =>
  Array.from({ length: count }).reduce<PlaceWalk | undefined>(
    (walk) => stepPlaces(open(places, walk), 1),
    enterPlaces(open(places)),
  );

const readPhrase = (walk: PlaceWalk | undefined) => walk?.place.phraseIndex;

const readBeside = (places: Place[], walk: PlaceWalk | undefined) => [
  readPhrase(stepPlaces(open(places, walk), -1)),
  readPhrase(stepPlaces(open(places, walk), 1)),
];

const toRange = (start: number, end: number) => ({
  fromFrame: 48_000 * start,
  toFrame: 48_000 * end,
});

describe('The walk over the places', () => {
  it('begins at the worst and ends at the mildest', () => {
    expect(readPhrase(goOn(0))).toBe(4);
    expect(readBeside(all, goOn(0))).toEqual([undefined, 1]);
    expect(readBeside(all, goOn(1))).toEqual([4, 7]);
    expect(readBeside(all, goOn(2))).toEqual([1, undefined]);
    expect(readBeside(all, undefined)).toEqual([undefined, undefined]);
  });

  it('leads nowhere from the only place', () => {
    expect(readBeside([worst], goOn(0))).toEqual([undefined, undefined]);
  });

  it('goes on in time order over places that are equally bad', () => {
    const equal = [2, 5, 8].map((phraseIndex) => createPlace(phraseIndex, 2));

    expect([0, 1, 2, 3].map((count) => readPhrase(goOn(count, equal)))).toEqual(
      [2, 5, 8, undefined],
    );
  });

  it('passes over a place that has been sung well', () => {
    expect(readBeside([worst, mildest], goOn(0))).toEqual([undefined, 7]);
    expect(readBeside([second, mildest], goOn(2))).toEqual([1, undefined]);
  });

  it('goes on from the place one left, and back to it', () => {
    const left = leavePlace(goOn(1));

    expect(left?.here).toBe(false);
    expect(readBeside(all, left)).toEqual([1, 7]);
    expect(stepPlaces(open(all, left), -1)).toEqual(goOn(1));
    expect(readBeside(all, leavePlace(goOn(0)))).toEqual([4, 1]);
    expect(readBeside(all, leavePlace(goOn(2)))).toEqual([7, undefined]);
  });

  it('offers a place mended by half where it belongs now', () => {
    const mended = createPlace(4, 2);
    const places = [second, mended, mildest];
    const next = stepPlaces(open(places, leavePlace(goOn(0))), 1);

    expect(readPhrase(next)).toBe(1);
    expect(readBeside(places, next)).toEqual([undefined, 4]);
    expect(readBeside(places, stepPlaces(open(places, next), 1))).toEqual([
      1, 7,
    ]);
  });

  it('goes on from how bad a place was when it is no longer one', () => {
    expect(readBeside([worst, mildest], goOn(1))).toEqual([4, 7]);
    expect(readBeside([worst, mildest], leavePlace(goOn(1)))).toEqual([4, 7]);
  });

  it('begins at the worst when it is turned on again', () => {
    expect(readPhrase(enterPlaces(open(all, goOn(1))))).toBe(4);
  });

  it('keeps an edge one has pulled, and is left when the place is out', () => {
    const before = toRange(39, 43);
    const pulled = pullPlace(goOn(0), { before, range: toRange(38, 43) });
    const back = stepPlaces(open(all, stepPlaces(open(all, pulled), 1)), -1);

    expect(back?.place.piece).toEqual({ start: 38, end: 43 });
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
