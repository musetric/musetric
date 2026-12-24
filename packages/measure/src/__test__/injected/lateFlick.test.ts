import { expect, it } from 'vitest';
import { drag, flick, zero } from '../gestureMoves.js';
import { isLateFlick } from './lateFlick.js';

const createInputs = (releasedAt: number) => [
  { at: 1000, type: 'pointerdown', x: 0, y: 0 },
  { at: 1000 + releasedAt, type: 'pointerup', x: 0, y: 0 },
];

it('takes a flick the page heard about on time', () => {
  expect(isLateFlick(flick('mouse'), createInputs(235))).toBe(false);
});

it('finds a flick that came as a slow drag', () => {
  expect(isLateFlick(flick('mouse'), createInputs(343))).toBe(true);
});

it('takes a drag that rests before the release however long it took', () => {
  const rested = drag('mouse', zero, { to: { x: 0.2, y: 0 } });
  expect(isLateFlick(rested, createInputs(3000))).toBe(false);
});
