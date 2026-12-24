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
const piece = { from: 3.5, to: 6.6 };

const place = (secondWidth: number) =>
  placeLaneWords({
    subtitle,
    piece,
    width: 8 * secondWidth,
    getX: (seconds) => seconds * secondWidth,
    measure: (text) => text.length * 6,
  });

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

  it('give way to one name of the loop where they do not', () => {
    const [name, ...rest] = place(20);
    expect(rest).toEqual([]);
    expect(name.inside).toBe(true);
    expect(name.x).toBe(79);
    expect(name.text).toBe('shines…');
  });
});
