import { describe, expect, it } from 'vitest';
import { createSongPieces, leastPieceSungSeconds } from '../piece.js';

const lineSeconds = 5;
const lineCount = 10;
const wordsOfLine = 4;

const words = Array.from({ length: lineCount * wordsOfLine }, (_, word) => {
  const start =
    Math.floor(word / wordsOfLine) * lineSeconds + (word % wordsOfLine);
  return {
    start,
    end: start + 0.9,
    endsLine: word % wordsOfLine === wordsOfLine - 1,
  };
});

const lead = {
  blockSeconds: 0.1,
  lufs: Array.from({ length: lineCount * lineSeconds * 10 }, (_, block) =>
    block % 50 < 40 ? -20 : -90,
  ),
};

describe('the piece sung in the calibration', () => {
  const pieces = createSongPieces(words, lead);

  it('holds enough of the singer and ends where a line ends', () => {
    const piece = pieces?.startingWithLineAt(10.2);
    expect(piece).toMatchObject({ first: 8, last: 19 });
    expect(piece?.sungSeconds).toBeGreaterThanOrEqual(leastPieceSungSeconds);
    expect(piece?.fromSeconds).toBeCloseTo(9.7, 6);
    expect(piece?.toSeconds).toBeCloseTo(24.2, 6);
  });

  it('takes earlier lines at the end of the song', () => {
    expect(pieces?.startingWithLineAt(48)).toMatchObject({
      first: 28,
      last: 39,
    });
    expect(pieces?.startingWithLineAt(500)).toMatchObject({ last: 39 });
  });

  it('begins with the line that is sung at a moment', () => {
    expect(pieces?.startingWithLineAt(12.5)).toMatchObject({ first: 8 });
    expect(pieces?.startingWithLineAt(14.5)).toMatchObject({ first: 12 });
  });

  it('ends at a rest where a line has no end', () => {
    const endless = words.map((word) => ({ ...word, endsLine: false }));
    const piece = createSongPieces(endless, lead)?.startingWithLineAt(0);
    expect(piece).toMatchObject({ first: 0, last: 11 });
  });

  it('counts the words in a song whose singer was not measured', () => {
    const piece = createSongPieces(words, undefined)?.startingWithLineAt(0);
    expect(piece?.sungSeconds).toBeCloseTo(12 * 0.9, 6);
  });

  it('is absent in a song with no words', () => {
    expect(createSongPieces([], lead)).toBeUndefined();
  });
});
