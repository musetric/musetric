import { expect, it } from 'vitest';
import { getLoopOfLine } from '../../loop/loopRange.js';
import { getSubtitlePlace } from '../subtitlePlace.js';

const sampleRate = 1000;

const createLine = (...words: [start: number, end: number][]) => ({
  text: '',
  start: words[0][0],
  end: words[words.length - 1][1],
  words: words.map((word) => ({ text: '', start: word[0], end: word[1] })),
});

const lines = [
  createLine([4, 5], [5, 6.15]),
  createLine([6, 7], [8, 9]),
  createLine([12, 13], [13, 14]),
  createLine([30, 31]),
];

const toRange = (from: number, to: number) => ({
  fromFrame: from * sampleRate,
  toFrame: to * sampleRate,
});

const getLitLines = (
  range: ReturnType<typeof toRange> | undefined,
  ...times: number[]
) =>
  times.map((time) => {
    const place = getSubtitlePlace(lines, time, range, sampleRate);
    return place.lit ? place.pastCount : undefined;
  });

it('lights only the line of a loop, from its start to its end', () => {
  const range = getLoopOfLine(lines, 1, {
    duration: 40,
    metronomeDownbeats: [],
    sampleRate,
  });
  expect(range).toEqual(toRange(6, 9.5));
  expect(getLitLines(undefined, 6, 6.2, 9.1)).toEqual([0, 1, 2]);
  expect(getLitLines(range, 6, 6.2, 9.1, 9.49)).toEqual([1, 1, 1, 1]);
  expect(getLitLines(toRange(6, 10.2), 9.1, 10.19)).toEqual([1, 1]);
});

it('goes through the lines of a longer loop', () => {
  const range = toRange(6, 14.5);
  expect(getLitLines(range, 6, 8.9, 9.1, 14.4)).toEqual([1, 1, 2, 2]);
});

it('lights no line in a loop without words', () => {
  const range = toRange(16, 24);
  expect(getSubtitlePlace(lines, 20, range, sampleRate)).toEqual({
    pastCount: 3,
    lit: false,
  });
});
