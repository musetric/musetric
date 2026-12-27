import { type Place } from '@musetric/engine';
import { describe, expect, it } from 'vitest';
import { comparePlaces } from '../comparePlaces.js';

const createPlace = (phraseIndex: number): Place => ({
  phraseIndex,
  kind: 'pitch',
  start: phraseIndex * 10,
  end: phraseIndex * 10 + 1,
  piece: { start: phraseIndex * 10, end: phraseIndex * 10 + 2 },
  cents: 100,
  lateSeconds: 0,
  weight: 1,
  lowCents: 5000,
  highCents: 5100,
});

const [first, second] = [createPlace(1), createPlace(2)];

describe('the change of the places after singing', () => {
  it.each([
    ['the first places', [], [first], 'first'],
    ['a place more', [first], [second, first], 'changed'],
    ['a place less', [first, second], [second], 'changed'],
    ['another place instead', [first], [second], 'changed'],
    ['the last place gone', [first], [], 'none'],
    ['another order', [first, second], [second, first], undefined],
    ['none before and none now', [], [], undefined],
  ])('tells of %s', (_what, before, now, change) => {
    expect(comparePlaces(before, now)).toBe(change);
  });
});
