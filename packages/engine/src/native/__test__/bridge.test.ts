import { describe, expect, it } from 'vitest';
import { readNativeEvent } from '../bridge.js';

const asJson = (words: (number | string)[]): unknown =>
  JSON.parse(JSON.stringify({ type: 'events', words }));

describe('the events of the native engine on the page', () => {
  it('gives back the words that travel by name', () => {
    const event = readNativeEvent(
      asJson([3, 'Infinity', 1.5, '-Infinity', 'NaN', 0]),
    );
    expect(event.type).toBe('events');
    if (event.type !== 'events') {
      return;
    }
    expect(event.words.slice(0, 4)).toEqual([
      3,
      Number.POSITIVE_INFINITY,
      1.5,
      Number.NEGATIVE_INFINITY,
    ]);
    expect(Number.isNaN(event.words[4])).toBe(true);
    expect(event.words[5]).toBe(0);
  });

  it('fails the engine with a batch it cannot read', () => {
    const event = readNativeEvent(
      JSON.parse(JSON.stringify({ type: 'events', words: [1, 'loud', 2] })),
    );
    expect(event.type).toBe('failed');
    if (event.type === 'failed') {
      expect(event.reason).toMatch(/could not read/u);
    }
  });
});
