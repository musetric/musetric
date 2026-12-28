import { describe, expect, it } from 'vitest';
import { createPieceMotion, type PieceClock } from '../pieceMotion.js';

const clock: PieceClock = {
  piece: { from: 20, to: 36 },
  sung: true,
  running: true,
  still: false,
  seconds: 17,
  width: 700,
  nowMs: 0,
};

const openMotion = () => {
  const motion = createPieceMotion();
  const cursorAt = (change: Partial<PieceClock>) => {
    const { view, seconds } = motion.move({ ...clock, ...change });
    const { startX, perSecond } = view;
    return {
      seconds,
      startX,
      cursorX: startX + (seconds - clock.piece.from) * perSecond,
    };
  };
  return cursorAt;
};

describe('the wave of a piece that is sung', () => {
  it('waits at the beginning of the count until the song runs', () => {
    const cursorAt = openMotion();
    expect(cursorAt({ seconds: 20, running: false }).seconds).toBeCloseTo(17);
    expect(cursorAt({ seconds: 20 }).seconds).toBeCloseTo(17);
    expect(cursorAt({ seconds: 17.5 }).seconds).toBeCloseTo(17.5);
  });

  it('runs under a cursor that stands', () => {
    const cursorAt = openMotion();
    const count = cursorAt({ seconds: 18 });
    const sung = cursorAt({ seconds: 30 });
    expect(count.cursorX).toBeCloseTo(266);
    expect(sung.cursorX).toBeCloseTo(266);
    expect(count.startX - sung.startX).toBeCloseTo(1200);
  });

  it('holds its end when the song turns back or stops', () => {
    const cursorAt = openMotion();
    cursorAt({ seconds: 18 });
    cursorAt({ seconds: 35.9 });
    expect(cursorAt({ seconds: 20 }).seconds).toBeCloseTo(35.9);
    expect(cursorAt({ seconds: 20, running: false }).seconds).toBeCloseTo(35.9);
  });
});
