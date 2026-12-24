import { describe, expect, it } from 'vitest';
import { getLoopOfLine } from '../loopRange.js';
import { getLoopBeside } from '../loopSteps.js';

const sampleRate = 1000;

const createLine = (...starts: number[]) => ({
  text: '',
  start: starts[0],
  end: starts[starts.length - 1] + 1,
  words: starts.map((start) => ({ text: '', start, end: start + 1 })),
});

const lines = [
  createLine(4, 5, 6),
  createLine(10, 11, 12),
  createLine(30, 31),
  createLine(34, 35),
];

const timing = {
  duration: 40,
  metronomeDownbeats: [1, 3.1, 5, 7, 9, 11, 13, 15],
  sampleRate,
};

const toRange = (from: number, to: number) => ({
  fromFrame: from * sampleRate,
  toFrame: to * sampleRate,
});

describe('a step of the loop', () => {
  it('goes to the line before and to the line after', () => {
    const range = getLoopOfLine(lines, 1, timing);
    expect(getLoopBeside(lines, range, 'from', timing)).toEqual(
      getLoopOfLine(lines, 0, timing),
    );
    expect(getLoopBeside(lines, range, 'to', timing)).toEqual(
      getLoopOfLine(lines, 2, timing),
    );
  });

  it('leaves a loop of several lines past its own ends', () => {
    const range = toRange(10, 32);
    expect(getLoopBeside(lines, range, 'from', timing)).toEqual(
      getLoopOfLine(lines, 0, timing),
    );
    expect(getLoopBeside(lines, range, 'to', timing)).toEqual(
      getLoopOfLine(lines, 3, timing),
    );
  });

  it('finds the lines around a loop with no words', () => {
    const range = toRange(16, 24);
    expect(getLoopBeside(lines, range, 'from', timing)).toEqual(
      getLoopOfLine(lines, 1, timing),
    );
    expect(getLoopBeside(lines, range, 'to', timing)).toEqual(
      getLoopOfLine(lines, 2, timing),
    );
  });

  it('ends at the first and at the last line', () => {
    const first = getLoopOfLine(lines, 0, timing);
    const last = getLoopOfLine(lines, 3, timing);
    expect(getLoopBeside(lines, first, 'from', timing)).toBeUndefined();
    expect(getLoopBeside(lines, last, 'to', timing)).toBeUndefined();
  });

  it('moves by its own length in a song without lyrics, on the bars', () => {
    const range = toRange(7, 11);
    expect(getLoopBeside([], range, 'from', timing)).toEqual(toRange(3.1, 7));
    expect(getLoopBeside([], range, 'to', timing)).toEqual(toRange(11, 15));
    const start = toRange(0.5, 8);
    expect(getLoopBeside([], start, 'from', timing)).toBeUndefined();
    const end = toRange(32, 38);
    expect(getLoopBeside([], end, 'to', timing)).toEqual(toRange(38, 40));
    expect(getLoopBeside([], toRange(9.1, 10.1), 'to', timing)).toBeDefined();
  });

  it('moves by its own bars where they differ in length, on and back', () => {
    const uneven = { ...timing, metronomeDownbeats: [1, 4, 6, 10, 13, 18, 20] };
    const first = toRange(1, 6);
    const second = toRange(6, 13);
    const third = toRange(13, 20);
    expect(getLoopBeside([], first, 'to', uneven)).toEqual(second);
    expect(getLoopBeside([], second, 'to', uneven)).toEqual(third);
    expect(getLoopBeside([], third, 'from', uneven)).toEqual(second);
    expect(getLoopBeside([], second, 'from', uneven)).toEqual(first);
    expect(getLoopBeside([], third, 'to', uneven)).toEqual(toRange(20, 27));
    expect(getLoopBeside([], first, 'from', uneven)).toEqual(toRange(0, 1));
  });
});
