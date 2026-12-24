import { describe, expect, it } from 'vitest';
import { getLoopAtTime } from '../loopRange.js';

const sampleRate = 1000;

const timing = {
  duration: 40,
  metronomeDownbeats: [0.5, 5, 10, 15, 20, 25, 30, 35],
  sampleRate,
};

const toRange = (from: number, to: number) => ({
  fromFrame: from * sampleRate,
  toFrame: to * sampleRate,
});

const line = {
  text: '',
  start: 4,
  end: 6,
  words: [{ text: '', start: 4, end: 6 }],
};

describe('a loop in a song without lyrics', () => {
  it.each([
    ['before the first bar', 0, toRange(0, 8)],
    ['at the first bar', 0.5, toRange(0.5, 20)],
    ['inside a bar', 12, toRange(10, 30)],
    ['with four bars left', 19, toRange(15, 35)],
    ['in the last bars', 31, toRange(31, 39)],
    ['near the end', 36, toRange(36, 40)],
  ])('takes four bars or 8 s, %s', (_place, time, range) => {
    expect(getLoopAtTime([], time, timing)).toEqual(range);
  });

  it.each([
    ['at the start', 0, toRange(0, 8)],
    ['in the middle', 12, toRange(12, 20)],
    ['near the end', 36, toRange(36, 40)],
  ])('takes 8 s where no beats were found, %s', (_place, time, range) => {
    const beatless = { ...timing, metronomeDownbeats: [] };
    expect(getLoopAtTime([], time, beatless)).toEqual(range);
  });
});

describe('a loop in the last second of the song', () => {
  it.each([
    ['no lyrics', []],
    ['its last line behind', [line]],
  ])('is a whole second inside a song with %s', (_song, subtitle) => {
    for (const time of [39.01, 39.7, 40]) {
      expect(getLoopAtTime(subtitle, time, timing)).toEqual(toRange(39, 40));
    }
  });
});
