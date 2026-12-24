import { type api } from '@musetric/api';
import { describe, expect, it } from 'vitest';
import { getLoopRunUp, getLoopTryPlan, getLoopWords } from '../loopTryPlan.js';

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
  it('leads to the first word and is sung after the last one', () => {
    const range = rangeOf(9.5, 13.4);
    expect(getLoopRunUp({ ...song, range })?.singAt).toBe(10);
    expect(getLoopTryPlan({ ...song, range })).toEqual({
      startFrame: 7000,
      singFrame: 10000,
      sungFrame: 12800,
    });
  });

  it.each([
    ['a first word more than a second after its start', rangeOf(8.5, 13.4)],
    ['a first word that began before it', rangeOf(10.2, 13.4)],
    ['no words', rangeOf(20, 24)],
  ])('leads to the start of a loop with %s', (_name, range) => {
    expect(getLoopRunUp({ ...song, range })?.singAt).toBe(
      range.fromFrame / sampleRate,
    );
  });

  it('is sung at the end of a loop with no words', () => {
    const range = rangeOf(20, 24);
    expect(getLoopTryPlan({ ...song, range })?.sungFrame).toBe(range.toFrame);
  });

  it('knows the words between the edges of the loop', () => {
    expect(getLoopWords({ ...song, range: rangeOf(10.9, 14.9) })).toBe(
      'two three four',
    );
  });
});
