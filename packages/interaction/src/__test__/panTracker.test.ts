import { describe, expect, it } from 'vitest';
import { createInertialDragPhysics } from '../inertialDrag.js';
import { createPanTracker } from '../panTracker.js';

const { createVelocityTracker } = createInertialDragPhysics();

type Move = [x: number, time: number];

const letGoAfter = (moves: Move[], releasedAt: number, busy?: Move[]) => {
  const tracker = createPanTracker({ createVelocityTracker });
  const [[startX, startTime], ...later] = moves;
  const pointer = { id: 1, type: 'touch' as const, y: 0 };
  tracker.start({ ...pointer, x: startX, time: startTime });
  const hear = (heard: Move[]) => {
    const places = heard.map((move) => ({
      ...pointer,
      x: move[0],
      time: move[1],
    }));
    tracker.update(places[places.length - 1], places);
  };
  for (const move of later) {
    hear([move]);
  }
  if (busy) {
    hear(busy);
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

  it('is that of the last moves the page hears as one', () => {
    const moves: Move[] = [0, 20, 40].map((time) => [2 * time, time]);
    const busy: Move[] = [60, 80, 100, 120, 140, 160].map((time) => [
      80 + 3 * (time - 40),
      time,
    ]);
    expect(letGoAfter(moves, 160, busy)).toBe(3000);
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
