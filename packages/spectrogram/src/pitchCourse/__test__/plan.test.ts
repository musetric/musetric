import { describe, expect, it } from 'vitest';
import {
  createPitchPlanner,
  getUsualSize,
  type PitchCourse,
  type PitchPlanner,
  readPitchCourse,
} from '../index.js';

type Sung = {
  seconds: number;
  pitch?: number;
};

const toLine = (parts: Sung[]): number[] =>
  parts.flatMap((part) =>
    new Array<number>(part.seconds * 100).fill((part.pitch ?? 0) * 100),
  );

const size = 14;
const most = 28;

const readMiddle = (course: PitchCourse, seconds: number): number => {
  const { low, high } = readPitchCourse(course, seconds);
  return (low + high) / 2;
};

const readFastest = (course: PitchCourse, seconds: number): number => {
  const step = 0.02;
  let fastest = 0;
  for (let at = 0; at < seconds; at += step) {
    const by = readMiddle(course, at + step) - readMiddle(course, at);
    fastest = Math.max(fastest, Math.abs(by) / step);
  }
  return fastest;
};

describe('The place of the notes along a song', () => {
  it('stands still where the voice stays in view', () => {
    const line = toLine([
      { seconds: 5, pitch: 60 },
      { seconds: 5, pitch: 65 },
      { seconds: 5, pitch: 58 },
    ]);
    const course = createPitchPlanner(line).plan({ size, mostSize: most });
    expect(course.moves).toEqual([]);
    expect(course.size).toBe(size);
  });

  it('goes to a far phrase in the rest before it and stands there', () => {
    const line = toLine([
      { seconds: 10, pitch: 55 },
      { seconds: 4 },
      { seconds: 10, pitch: 75 },
    ]);
    const course = createPitchPlanner(line).plan({ size, mostSize: most });
    expect(course.moves).toHaveLength(1);
    const [move] = course.moves;
    expect(move.startsAt + move.seconds / 2).toBeGreaterThan(10);
    expect(move.startsAt + move.seconds).toBeLessThan(14);
    const before = readPitchCourse(course, 5);
    const after = readPitchCourse(course, 14);
    expect(before.low).toBeLessThan(55);
    expect(before.high).toBeGreaterThan(55);
    expect(after.low).toBeLessThan(75);
    expect(after.high).toBeGreaterThan(75);
  });

  it('moves no faster than 6 semitones a second', () => {
    const line = toLine([
      { seconds: 10, pitch: 50 },
      { seconds: 0.5 },
      { seconds: 10, pitch: 80 },
    ]);
    const course = createPitchPlanner(line).plan({ size, mostSize: size });
    expect(readFastest(course, 20)).toBeLessThan(6.01);
    const later = readPitchCourse(course, 20);
    expect(later.low).toBeLessThan(80);
    expect(later.high).toBeGreaterThan(80);
  });

  it('opens for a wide phrase, and never when the size is chosen', () => {
    const leaps = Array.from({ length: 10 }, () => [
      { seconds: 0.5, pitch: 52 },
      { seconds: 0.5, pitch: 72 },
    ]).flat();
    const line = toLine([
      { seconds: 15, pitch: 60 },
      ...leaps,
      { seconds: 15, pitch: 60 },
    ]);
    const planner = createPitchPlanner(line);
    const opened = planner.plan({ size, mostSize: most });
    const inLeaps = readPitchCourse(opened, 20);
    expect(inLeaps.low).toBeLessThan(52);
    expect(inLeaps.high).toBeGreaterThan(72);
    const first = readPitchCourse(opened, 5);
    expect(first.high - first.low).toBeCloseTo(size);

    const chosen = planner.plan({ size, mostSize: size, nearestFirst: true });
    expect(chosen.moves.every((move) => move.size === 0)).toBe(true);
  });

  it('starts from where the hand left it', () => {
    const line = toLine([{ seconds: 30, pitch: 60 }]);
    const course = createPitchPlanner(line).plan({
      size,
      mostSize: size,
      start: { seconds: 10, center: 75 },
      nearestFirst: true,
    });
    expect(readMiddle(course, 10)).toBe(75);
    expect(course.moves[0].startsAt).toBeGreaterThanOrEqual(10);
    const later = readPitchCourse(course, 20);
    expect(later.low).toBeLessThan(60);
    expect(later.high).toBeGreaterThan(60);
  });

  it('stands still in a loop whose notes fit, and only there', () => {
    const line = toLine([
      { seconds: 10, pitch: 55 },
      { seconds: 10, pitch: 80 },
    ]);
    const planner = createPitchPlanner(line);
    const usual = { size, mostSize: most };
    expect(planner.planStill(usual)).toBeUndefined();
    const stretch = { from: 11, to: 19 };
    const loop = planner.planStill({ ...usual, stretch });
    expect(loop).toEqual({ center: 80, size: 18, moves: [] });
    const chosen = { size, mostSize: size, stretch, nearestFirst: true };
    expect(planner.plan(chosen)).toEqual({ center: 80, size, moves: [] });
  });

  it('is the middle of the song in a loop where nobody sings', () => {
    const line = toLine([{ seconds: 10, pitch: 80 }, { seconds: 10 }]);
    const planner = createPitchPlanner(line);
    const stretch = { from: 12, to: 18 };
    const usual = { size, mostSize: most, stretch };
    expect(planner.planStill(usual)?.center).toBe(80);
    const chosen = { size, mostSize: size, stretch, nearestFirst: true };
    expect(planner.plan(chosen)).toEqual({ center: 80, size, moves: [] });
  });
});

describe('A pitch too short to be sung', () => {
  const usual = { size, mostSize: 48 };
  const stretch = { from: 0, to: 6 };
  const planWith = (rest: number, slip: Sung): PitchPlanner =>
    createPitchPlanner(
      toLine([
        { seconds: 3, pitch: 60 },
        { seconds: rest },
        slip,
        { seconds: rest },
        { seconds: 3, pitch: 62 },
      ]),
    );

  it.each([
    ['between words', 0.5, 84],
    ['in the middle of a note', 0, 40],
  ])('%s moves the view no more than a rest', (_, rest, pitch) => {
    const slipped = planWith(rest, { seconds: 0.05, pitch });
    const clean = planWith(rest, { seconds: 0.05 });
    expect(slipped.wholeSize).toBe(clean.wholeSize);
    expect(slipped.planStill({ ...usual, stretch })).toEqual(
      clean.planStill({ ...usual, stretch }),
    );
    expect(slipped.plan(usual)).toEqual(clean.plan(usual));
  });

  it('lasts under 60 ms: a note that long is in view', () => {
    const planner = planWith(0.5, { seconds: 0.06, pitch: 84 });
    const course = planner.planStill({ ...usual, stretch });
    expect(course && readPitchCourse(course, 3).high).toBeGreaterThan(84);
  });
});

describe('The usual size of the notes', () => {
  it('is about 20 rows, each from 14 to 22 px', () => {
    expect(getUsualSize(360, 60)).toBe(20);
    expect(getUsualSize(210, 60)).toBe(15);
    expect(getUsualSize(880, 70)).toBe(40);
  });

  it('holds the whole song when its rows are at least 14 px', () => {
    expect(getUsualSize(360, 25)).toBe(25);
    expect(getUsualSize(360, 26)).toBe(20);
  });
});
