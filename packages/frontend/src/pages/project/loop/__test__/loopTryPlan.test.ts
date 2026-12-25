import { type api } from '@musetric/api';
import { describe, expect, it } from 'vitest';
import {
  getFirstLineOfLoop,
  getLoopRunUp,
  getLoopTryPlan,
} from '../loopTryPlan.js';

const sampleRate = 1000;

const line = (start: number, texts: string[]): api.subtitle.Segment => ({
  start,
  end: start + texts.length,
  text: texts.join(' '),
  words: texts.map((text, index) => ({
    text,
    start: start + index,
    end: start + index + 0.8,
  })),
});

const song = {
  subtitle: [line(10, ['one', 'two', 'three']), line(14, ['four', 'five'])],
  metronomeBeats: Array.from({ length: 40 }, (_, beat) => beat),
  tempoRatio: 1,
  sampleRate,
};

const rangeOf = (from: number, to: number) => ({
  fromFrame: from * sampleRate,
  toFrame: to * sampleRate,
});

describe('the plan of a try', () => {
  it('leads to the start of the loop and is sung after the last word', () => {
    const range = rangeOf(9.5, 13.4);
    expect(getLoopTryPlan({ ...song, range })).toEqual({
      startFrame: 6000,
      sungFrame: 12800,
    });
  });

  it.each([
    ['0.1 s after its start', 9.9],
    ['0.5 s after its start', 9.5],
    ['0.9 s after its start', 9.1],
    ['before its start', 10.2],
  ])('ends the count at a loop whose first word begins %s', (_name, from) => {
    const range = rangeOf(from, 13.4);
    expect(getLoopRunUp({ ...song, range })?.endsAt).toBe(from);
  });

  it('is sung at the end of a loop with no words', () => {
    const range = rangeOf(20, 24);
    expect(getLoopTryPlan({ ...song, range })?.sungFrame).toBe(range.toFrame);
  });

  it('is sung at the end of a loop that ends inside a word', () => {
    const range = rangeOf(11, 12.3);
    expect(getLoopTryPlan({ ...song, range })?.sungFrame).toBe(range.toFrame);
  });

  it('knows the word that holds the whole loop', () => {
    const subtitle = [
      {
        ...line(10, ['one']),
        words: [
          { text: 'long', start: 10, end: 16 },
          { text: 'next', start: 16, end: 17 },
        ],
      },
    ];
    expect(
      getFirstLineOfLoop({ ...song, subtitle, range: rangeOf(14, 15.5) }),
    ).toBe('long');
    expect(
      getFirstLineOfLoop({ ...song, subtitle, range: rangeOf(14, 17) }),
    ).toBe('long next');
  });

  it('knows the first line alone, from the first word of the loop', () => {
    expect(getFirstLineOfLoop({ ...song, range: rangeOf(10.9, 14.9) })).toBe(
      'two three',
    );
    expect(getFirstLineOfLoop({ ...song, range: rangeOf(10.9, 11.9) })).toBe(
      'two',
    );
  });
});
