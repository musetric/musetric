import { type api } from '@musetric/api';
import { describe, expect, it } from 'vitest';
import { findLineBeyond, findLoopStop, getLoopStops } from '../loopStops.js';

const sampleRate = 1000;
const timing = { duration: 60, metronomeDownbeats: [], sampleRate };

const line = (start: number): api.subtitle.Segment => ({
  start,
  end: start + 4,
  text: 'one two three',
  words: [
    { text: 'one', start, end: start + 0.6 },
    { text: 'two', start: start + 1, end: start + 1.2 },
    { text: 'three', start: start + 3, end: start + 4 },
  ],
});
const subtitle = [line(10), line(14.4), line(30)];

describe('where an edge of a loop stops', () => {
  it('is an edge that a loop of the line or of the word has', () => {
    expect(getLoopStops(subtitle, 'to', timing).lines).toEqual([
      14_200, 18_900, 34_500,
    ]);
    expect(getLoopStops(subtitle, 'from', timing).lines).toEqual([
      9_500, 14_200, 29_500,
    ]);
    expect(getLoopStops([line(10)], 'to', timing).words).toEqual([
      10_800, 11_700, 14_500,
    ]);
    expect(getLoopStops([line(10)], 'from', timing).words).toEqual([
      9_500, 10_800, 12_500,
    ]);
  });

  it('is a line within 18 px, then a word within 9 px, then nothing', () => {
    const stops = { lines: [1_000], words: [1_100, 2_000] };
    expect(findLoopStop(stops, 1_170, 10)).toEqual({
      kind: 'line',
      position: 1_000,
    });
    expect(findLoopStop(stops, 1_185, 10)).toEqual({
      kind: 'word',
      position: 1_100,
    });
    expect(findLoopStop(stops, 1_910, 10)).toEqual({
      kind: 'word',
      position: 2_000,
    });
    expect(findLoopStop(stops, 1_905, 10)).toBeUndefined();
  });

  it('beyond the side is the next line, never the one it stands at', () => {
    const stops = { lines: [1_000, 5_000, 9_000], words: [] };
    expect(findLineBeyond(stops, 'to', 5_000, sampleRate)).toBe(9_000);
    expect(findLineBeyond(stops, 'from', 5_000, sampleRate)).toBe(1_000);
    expect(findLineBeyond(stops, 'to', 9_000, sampleRate)).toBeUndefined();
  });
});
