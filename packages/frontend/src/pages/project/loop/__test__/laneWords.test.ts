import { describe, expect, it } from 'vitest';
import { placeLaneWords } from '../laneWords.js';

const word = (text: string, start: number) => ({
  text,
  start,
  end: start + 0.4,
});
const line = (...words: ReturnType<typeof word>[]) => ({
  start: words[0].start,
  end: words[words.length - 1].end,
  text: words.map((item) => item.text).join(' '),
  words,
});
const subtitle = [
  line(word('The', 1), word('sun', 2)),
  line(word('shines', 4), word('bright', 5), word('today', 6)),
];

type Piece = { from: number; to: number };

const place = (secondWidth: number, piece: Piece = { from: 3.5, to: 7 }) =>
  placeLaneWords({
    subtitle,
    piece,
    width: 8 * secondWidth,
    getX: (seconds) => seconds * secondWidth,
    measure: (text) => text.length * 6,
  });

const placeInside = (secondWidth: number, piece: Piece) =>
  place(secondWidth, piece)
    .filter((item) => item.inside)
    .map((item) => [item.text, item.x]);

describe('the words on the lane of a loop', () => {
  it('stand at their times where they fit', () => {
    expect(place(50)).toEqual([
      { text: 'The', x: 50, inside: false },
      { text: 'sun', x: 100, inside: false },
      { text: 'shines', x: 200, inside: true },
      { text: 'bright', x: 250, inside: true },
      { text: 'today', x: 300, inside: true },
    ]);
  });

  it('keep clear of the handle where the loop begins with a word', () => {
    expect(placeInside(50, { from: 4, to: 7 })).toEqual([
      ['shines', 215],
      ['bright', 255],
      ['today', 300],
    ]);
  });

  it('stay at their times where the loop begins inside a word', () => {
    expect(placeInside(100, { from: 4.18, to: 7 })).toEqual([
      ['shines', 433],
      ['bright', 500],
      ['today', 600],
    ]);
  });

  it('are pushed on by the first one as far as they have no room', () => {
    expect(placeInside(45, { from: 4, to: 7.2 })).toEqual([
      ['shines', 195],
      ['bright', 235],
      ['today', 275],
    ]);
  });

  it('end before the handle where the loop ends with a word', () => {
    expect(placeInside(50, { from: 3.5, to: 6.62 }).at(-1)).toEqual([
      't…',
      300,
    ]);
  });

  it('leave the words outside the loop where they are', () => {
    const words = place(50, { from: 1, to: 2.6 });
    expect(words.filter((item) => !item.inside).map((item) => item.x)).toEqual([
      200, 250, 300,
    ]);
  });

  it.each([
    ['they do not fit', 20, { from: 3.5, to: 7 }, { x: 85, text: 'shine…' }],
    [
      'the last one has no room for a letter',
      50,
      { from: 3.5, to: 6.3 },
      { x: 190, text: 'shines bright tod…' },
    ],
  ])(
    'give way to one name of the loop where %s',
    (_name, secondWidth, piece, name) => {
      expect(place(secondWidth, piece)).toEqual([{ ...name, inside: true }]);
    },
  );
});
