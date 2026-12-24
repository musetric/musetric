import { expect, it } from 'vitest';
import { type GestureAction } from '../gestureRun.js';
import { isLateFlick } from './lateFlick.js';

const createDrag = (stayMs: number): GestureAction => ({
  kind: 'drag',
  pointer: 'mouse',
  from: { x: 0.8, y: 0.5 },
  to: { x: 0.3, y: 0.5 },
  stillMs: 0,
  durationMs: 180,
  stayMs,
});

const createInputs = (releasedMs: number) => [
  { at: 1000, type: 'pointerdown', x: 0, y: 0 },
  { at: 1000 + releasedMs, type: 'pointerup', x: 0, y: 0 },
];

it('takes a flick the page heard about on time', () => {
  expect(isLateFlick(createDrag(0), createInputs(235))).toBe(false);
});

it('finds a flick that came as a slow drag', () => {
  expect(isLateFlick(createDrag(0), createInputs(343))).toBe(true);
});

it('takes a drag that rests before the release however long it took', () => {
  expect(isLateFlick(createDrag(400), createInputs(3000))).toBe(false);
});
