import { describe, expect, it } from 'vitest';
import { createInertialDragPhysics } from '../inertialDrag.js';
import { createPanTracker } from '../panTracker.js';

const { createVelocityTracker } = createInertialDragPhysics();

type Move = [x: number, time: number];

const letGoAfter = (moves: Move[], releasedAt: number) => {
  const tracker = createPanTracker({ createVelocityTracker });
  const [[startX, startTime], ...later] = moves;
  const pointer = { id: 1, type: 'touch' as const, y: 0 };
  tracker.start({ ...pointer, x: startX, time: startTime });
  for (const [x, time] of later) {
    tracker.update({ ...pointer, x, time });
  }
  return tracker.end(releasedAt)?.velocity;
};

describe('the speed a finger lets go with', () => {
  it('is that of its last moves', () => {
    const moves: Move[] = [0, 20, 40, 60, 80].map((time) => [2 * time, time]);
    expect(letGoAfter(moves, 80)).toBe(2000);
  });

  it('is known when the page hears all the moves as one', () => {
    const moves: Move[] = [
      [0, 0],
      [160, 80],
    ];
    expect(letGoAfter(moves, 80)).toBe(2000);
  });

  it('takes no time in which the finger stood before it moved', () => {
    const moves: Move[] = [
      [0, 0],
      [20, 1000],
      [60, 1020],
      [100, 1040],
    ];
    expect(letGoAfter(moves, 1040)).toBe(2000);
  });

  it('is none after a rest', () => {
    const moves: Move[] = [0, 20, 40, 60, 80].map((time) => [2 * time, time]);
    expect(letGoAfter(moves, 180)).toBe(0);
  });
});
