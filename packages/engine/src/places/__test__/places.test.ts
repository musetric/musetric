import { describe, expect, it } from 'vitest';
import { countSungSeconds } from '../coverage.es.js';
import { type RecordingPiece } from '../phrases.es.js';
import { findPlaces } from '../places.cross.js';
import {
  createChance,
  type Glide,
  notes,
  phrases,
  sing,
  type Singing,
  singInstead,
  songSeconds,
  stepSeconds,
} from './singing.js';

const lead = sing();
const wholeTake: RecordingPiece[] = [
  { start: 0, end: songSeconds, takeId: 'first' },
];

const judgeSung = (singing: Singing, pieces = wholeTake) =>
  findPlaces({ stepSeconds, lead, recording: sing(singing), phrases, pieces });

const findSung = (singing: Singing, pieces = wholeTake) =>
  judgeSung(singing, pieces).places;

const inPhrase = (index: number, value: number) => (phrase: number) =>
  phrase === index ? value : 0;

const listFound = (singing: Singing, pieces = wholeTake) =>
  findSung(singing, pieces).map((place) => ({
    phraseIndex: place.phraseIndex,
    kind: place.kind,
    sign: Math.sign(place.kind === 'pitch' ? place.cents : place.lateSeconds),
  }));

const findOfLooseSinger = (seed: number) => {
  const chance = createChance(seed);
  const cents = phrases.map(() => 50 * (chance() - 0.5));
  const late = phrases.map(() => 0.1 * (chance() - 0.5));
  cents[3] += 150;
  return listFound({
    centsAt: (phrase) => cents[phrase],
    lateAt: (phrase) => late[phrase],
  });
};

const singInAnotherKey = (seed: number) => {
  const chance = createChance(seed);
  const cents = phrases.map(() => 200 * (chance() - 0.5) - 600);
  return findSung({ centsAt: (phrase) => cents[phrase] });
};

const findInstead = (toSing: readonly Glide[], sung: readonly Glide[]) =>
  findPlaces({
    stepSeconds,
    lead: singInstead(3, toSing),
    recording: singInstead(3, sung),
    phrases,
    pieces: wholeTake,
  }).places;

const lower = (glide: Glide, cents: number): Glide => ({
  ...glide,
  from: glide.from - cents,
  to: glide.to - cents,
});

const listKindsOfThreeLate = (first: (typeof notes)[number]) => {
  const [, , last = first] = notes.filter(
    (note) => note.phrase === first.phrase && note.start >= first.start,
  );
  return findSung({
    lateAt: (_, seconds) =>
      seconds >= first.start && seconds <= last.start ? 0.4 : 0,
  }).map((place) => place.kind);
};

describe('findPlaces', () => {
  it.each<[string, Singing]>([
    ['the same notes', {}],
    ['an octave lower', { centsAt: () => -1200 }],
    ['one phrase an octave lower', { centsAt: inPhrase(3, -1200) }],
    ['a phrase less than half a semitone off', { centsAt: inPhrase(3, 40) }],
    ['a phrase 0.08 s late', { lateAt: inPhrase(3, 0.08) }],
    ['everything 0.25 s late', { lateAt: () => 0.25 }],
    ['everything 0.25 s early', { lateAt: () => -0.25 }],
    ['nothing sung', { isSung: () => false }],
  ])('finds nothing in %s', (_, singing) => {
    expect(findSung(singing)).toEqual([]);
  });

  it('tells a phrase that is too high from one that is late', () => {
    expect(listFound({ centsAt: inPhrase(3, 120) })).toEqual([
      { phraseIndex: 3, kind: 'pitch', sign: 1 },
    ]);
    expect(listFound({ centsAt: inPhrase(5, -200) })).toEqual([
      { phraseIndex: 5, kind: 'pitch', sign: -1 },
    ]);
    expect(listFound({ lateAt: inPhrase(3, 0.3) })).toEqual([
      { phraseIndex: 3, kind: 'time', sign: 1 },
    ]);
    expect(listFound({ lateAt: inPhrase(5, -0.3) })).toEqual([
      { phraseIndex: 5, kind: 'time', sign: -1 },
    ]);
  });

  it('keeps a bad phrase apart from an octave and a steady lateness', () => {
    const found = findSung({
      centsAt: (phrase) => (phrase === 3 ? 120 : 0) - 1200,
      lateAt: (phrase) => (phrase === 6 ? 0.45 : 0.15),
    });

    expect(found).toHaveLength(2);
    const inOrder = found.toSorted(
      (left, right) => left.phraseIndex - right.phraseIndex,
    );
    expect(inOrder[0].phraseIndex).toBe(3);
    expect(inOrder[0].cents).toBeCloseTo(120, -1);
    expect(inOrder[1].phraseIndex).toBe(6);
    expect(inOrder[1].lateSeconds).toBeCloseTo(0.3, 1);
  });

  it('tells notes sung late from wrong ones, whatever the melody does there', () => {
    const kinds = notes
      .filter((_, index) => index % 5 === 0)
      .flatMap(listKindsOfThreeLate);

    expect(new Set(kinds)).toEqual(new Set(['time']));
  });

  it('leaves one short note alone', () => {
    const note = notes.find(
      (item) => item.phrase === 3 && item.end - item.start > 0.35,
    );
    const centsAt = (cents: number) => (_: number, seconds: number) =>
      note && seconds >= note.start && seconds < note.end ? cents : 0;

    expect(findSung({ centsAt: centsAt(65) })).toEqual([]);
    expect(findSung({ centsAt: centsAt(300) })).toHaveLength(1);
  });

  it('gives a place where the picture is yellow and none where it is green', () => {
    expect(findSung({ centsAt: inPhrase(3, 65) })).toEqual([]);
    expect(findSung({ lateAt: inPhrase(3, 0.12) })).toEqual([]);
    expect(
      findSung({ centsAt: inPhrase(3, 45), lateAt: inPhrase(3, 0.12) }),
    ).toEqual([]);
    expect(findSung({ centsAt: inPhrase(3, 85) })).toHaveLength(1);
  });

  it('gives every place, the worst first, pitch and time in one list', () => {
    const cents = [0, 80, 0, 150, 0, 90, 0, 110, 0, 0];

    const found = findSung({
      centsAt: (phrase) => cents[phrase],
      lateAt: inPhrase(8, 0.36),
    });

    expect(found.map((place) => place.phraseIndex)).toEqual([3, 8, 7, 5, 1]);
  });

  it('gives a place to each mistake, two of them in one phrase too', () => {
    const middle = (phrases[3].start + phrases[3].end) / 2;

    expect(
      findSung({
        centsAt: (phrase) => (phrase === 3 || phrase === 4 ? 90 : 0),
      }),
    ).toHaveLength(2);
    const [high, low, ...others] = findSung({
      centsAt: (phrase, seconds) => {
        const cents = seconds < middle ? 180 : -90;
        return phrase === 3 ? cents : 0;
      },
    });
    expect(others).toEqual([]);
    expect(high.cents).toBeGreaterThan(0);
    expect(high.end).toBeLessThan(middle + 0.5);
    expect(low.cents).toBeLessThan(0);
  });

  it('drops a phrase that is sung again well and keeps one that is worse', () => {
    const others = (phrase: number) => (phrase === 6 ? -120 : 0);
    const again = (cents: number) =>
      findSung({
        centsAt: (phrase) => (phrase === 3 ? cents : others(phrase)),
      }).map((place) => place.phraseIndex);

    expect(again(90)).toEqual([6, 3]);
    expect(again(10)).toEqual([6]);
    expect(again(200)).toEqual([3, 6]);
  });

  it('takes the steady lateness of each take out by itself', () => {
    const cut = phrases[5].start - 0.5;
    const pieces: RecordingPiece[] = [
      { start: 0, end: cut, takeId: 'first' },
      { start: cut, end: songSeconds, takeId: 'second' },
    ];

    expect(
      findSung({ lateAt: (phrase) => (phrase >= 5 ? 0.25 : 0) }, pieces),
    ).toEqual([]);
  });

  it('keeps in time a take that is sung in another key', () => {
    const seeds = Array.from({ length: 10 }, (_, index) => index + 11);

    for (const found of seeds.map(singInAnotherKey)) {
      expect(found).toHaveLength(phrases.length);
      for (const place of found) {
        expect(place.kind).toBe('pitch');
        expect(place.cents).toBeLessThan(-450);
        expect(place.lateSeconds).toBeCloseTo(0, 1);
      }
    }
  });

  it('does not take a low note for the same note beside it', () => {
    const [, , , { start }] = phrases;
    const short = { start, end: start + 0.35, from: 5600, to: 5600 };
    const long = { ...short, start: start + 0.4, end: start + 2.5 };

    const [place, ...others] = findInstead(
      [short, long],
      [lower(short, 180), long],
    );

    expect(others).toEqual([]);
    expect(place.kind).toBe('pitch');
    expect(place.cents).toBeCloseTo(-180, -1);
  });

  it('does not take a low falling line for an early one', () => {
    const [, , , { start }] = phrases;
    const held = { start, end: start + 0.4, from: 5600, to: 5600 };
    const falling = { ...held, start: start + 0.5, end: start + 1.5, to: 5000 };

    const [place, ...others] = findInstead(
      [held, falling],
      [held, lower(falling, 180)],
    );

    expect(others).toEqual([]);
    expect(place.start).toBeGreaterThanOrEqual(held.end);
    expect(place.kind).toBe('pitch');
    expect(place.cents).toBeCloseTo(-160, -2);
  });

  it('does not call one late phrase of its own take steady', () => {
    const [from, to] = [phrases[3].start - 0.5, phrases[3].end + 0.5];
    const pieces: RecordingPiece[] = [
      { start: 0, end: from, takeId: 'first' },
      { start: from, end: to, takeId: 'try' },
      { start: to, end: songSeconds, takeId: 'first' },
    ];

    expect(listFound({ lateAt: inPhrase(3, 0.3) }, pieces)).toEqual([
      { phraseIndex: 3, kind: 'time', sign: 1 },
    ]);
  });

  it('judges the part of a phrase sung again by its own take', () => {
    const middle = (phrases[3].start + phrases[3].end) / 2;
    const again = { start: middle - 1, end: middle + 1 };
    const isAgain = (seconds: number) =>
      seconds >= again.start && seconds < again.end;
    const first = sing({ lateAt: () => 0.16 });
    const second = sing({ centsAt: () => 35 });
    const recording = first.map((cents, step) =>
      isAgain(step * stepSeconds) ? second[step] : cents,
    );
    const pieces: RecordingPiece[] = [
      { start: 0, end: again.start, takeId: 'first' },
      { ...again, takeId: 'try' },
      { start: again.end, end: songSeconds, takeId: 'first' },
    ];

    expect(
      findPlaces({ stepSeconds, lead, recording, phrases, pieces }).places,
    ).toEqual([]);
  });

  it('takes most phrases of a take for steady, not the longest one', () => {
    const cut = phrases[5].start - 0.5;
    const long = { start: phrases[5].start, end: phrases[7].end };
    const recording = sing({
      lateAt: (phrase) => (phrase >= 5 && phrase <= 7 ? 0.3 : 0),
    });

    const { places: found } = findPlaces({
      stepSeconds,
      lead,
      recording,
      phrases: [...phrases.slice(0, 5), long, ...phrases.slice(8)],
      pieces: [
        { start: 0, end: cut, takeId: 'second' },
        { start: cut, end: songSeconds, takeId: 'first' },
      ],
    });

    expect(new Set(found.map((place) => place.phraseIndex))).toEqual(
      new Set([5]),
    );
    expect(found[0].lateSeconds).toBeCloseTo(0.3, 1);
  });

  it('finds a bad phrase of a singer who is never exact', () => {
    const seeds = Array.from({ length: 20 }, (_, index) => index + 11);

    expect(seeds.map(findOfLooseSinger)).toEqual(
      seeds.map(() => [{ phraseIndex: 3, kind: 'pitch', sign: 1 }]),
    );
  });

  it('tells the pitch from the first phrase and the time from 8 seconds on', () => {
    const onePhrase = [{ start: 0, end: phrases[0].end, takeId: 'first' }];
    const threePhrases = [{ start: 0, end: phrases[2].end, takeId: 'first' }];
    const middle = (phrases[0].start + phrases[0].end) / 2;
    const late: Singing = {
      lateAt: (phrase, seconds) => (phrase === 0 && seconds > middle ? 0.3 : 0),
    };

    expect(findSung({ centsAt: inPhrase(0, 150) }, onePhrase)).toHaveLength(1);
    expect(findSung(late, onePhrase)).toEqual([]);
    expect(findSung(late, threePhrases)).toHaveLength(1);
  });

  it('says how many seconds of notes it has judged', () => {
    const [first] = phrases;
    const inFirst = notes
      .filter((note) => note.phrase === 0)
      .reduce((sum, note) => sum + note.end - note.start, 0);

    expect(judgeSung({}).judgedSeconds).toBeGreaterThan(10 * 0.8 * 3);
    expect(
      judgeSung({}, [{ ...first, takeId: 'first' }]).judgedSeconds,
    ).toBeCloseTo(inFirst, 0);
    expect(judgeSung({ isSung: () => false }).judgedSeconds).toBe(0);
  });

  it('counts a second of the song once and no rest between the phrases', () => {
    const [first, second] = phrases;
    const takes = [
      { start: 0, end: second.end },
      { start: first.start, end: first.end },
    ];

    expect(countSungSeconds(phrases, takes)).toBeCloseTo(8, 5);
  });
});
