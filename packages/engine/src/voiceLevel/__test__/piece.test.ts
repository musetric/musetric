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
    const piece = pieces?.startingAt(10.2);
    expect(piece).toMatchObject({ first: 8, last: 19 });
    expect(piece?.sungSeconds).toBeGreaterThanOrEqual(leastPieceSungSeconds);
    expect(piece?.fromSeconds).toBeCloseTo(9.7, 6);
    expect(piece?.toSeconds).toBeCloseTo(24.2, 6);
  });

  it('begins earlier at the end of the song', () => {
    const piece = pieces?.startingAt(48);
    expect(piece?.last).toBe(39);
    expect(piece?.sungSeconds).toBeGreaterThanOrEqual(leastPieceSungSeconds);
    expect(piece?.fromSeconds).toBeLessThan(40);
  });

  it('stops an edge where too little would be sung', () => {
    const piece = pieces?.startingAt(10);
    if (!pieces || !piece) {
      throw new Error('The song has no piece');
    }
    const later = pieces.withStartAt(piece, 23);
    expect(later.last).toBe(piece.last);
    expect(later.sungSeconds).toBeGreaterThanOrEqual(leastPieceSungSeconds);
    const sooner = pieces.withEndAt(piece, 11);
    expect(sooner.first).toBe(piece.first);
    expect(sooner.sungSeconds).toBeGreaterThanOrEqual(leastPieceSungSeconds);
    expect(pieces.withEndAt(piece, 34).toSeconds).toBeGreaterThan(33);
  });

  it('begins with the line that is sung at a moment', () => {
    expect(pieces?.startingWithLineAt(12.5)).toMatchObject({ first: 8 });
    expect(pieces?.startingWithLineAt(14.5)).toMatchObject({ first: 12 });
  });

  it('goes from line to line and stops at both ends of the song', () => {
    const second = pieces?.startingAt(5);
    if (!pieces || !second) {
      throw new Error('The song has no piece');
    }
    const first = pieces.beside(second, 'before');
    expect(first?.first).toBe(0);
    expect(first && pieces.beside(first, 'before')).toBeUndefined();
    expect(pieces.beside(second, 'after')?.first).toBe(8);
    const lastPiece = pieces.startingAt(48);
    expect(pieces.beside(lastPiece, 'after')).toBeUndefined();
  });

  it('counts the words in a song whose singer was not measured', () => {
    const piece = createSongPieces(words, undefined)?.startingAt(0);
    expect(piece?.sungSeconds).toBeCloseTo(12 * 0.9, 6);
  });

  it('is absent in a song with no words', () => {
    expect(createSongPieces([], lead)).toBeUndefined();
  });
});
