import {
  type GestureCheck,
  goesOn,
  holds,
  movesLine,
  stands,
} from './analysis/gestureChecks.js';
import { type Gesture, type GestureAction } from './gestureRun.js';
import { type InputModifier, type PointerKind } from './measureInput.js';

const dragMs = 500;
const stayMs = 400;
export const clickMs = 60;
export const grabMs = 450;
export const lockPx = 18;

type Ratio = { x: number; y: number };

type DragOptions = {
  to?: Ratio;
  modifier?: InputModifier;
  stillMs?: number;
  durationMs?: number;
  stayMs?: number;
};

export const drag = (
  pointer: PointerKind,
  from: Ratio,
  options: DragOptions = {},
): GestureAction => ({
  kind: 'drag',
  pointer,
  modifier: options.modifier,
  from,
  to: options.to ?? from,
  stillMs: options.stillMs ?? 0,
  durationMs: options.to ? (options.durationMs ?? dragMs) : 0,
  stayMs: options.stayMs ?? stayMs,
});

export const on = (
  place: Gesture['place'],
  action: GestureAction,
  inLoop = false,
): Gesture => ({ place, action, inLoop, stopped: false });

export const still = [holds, stands, goesOn];
export const picturePoint = { x: 0.7, y: 0.35 };
export const leftPoint = { x: 0.45, y: 0.35 };
export const zero = { x: 0, y: 0 };
const flickFrom = { x: 0.8, y: 0.35 };
const flickTo = { x: 0.3, y: 0.35 };

export const flick = (pointer: PointerKind): GestureAction =>
  drag(pointer, flickFrom, { to: flickTo, durationMs: 180, stayMs: 0 });

export type GestureCase = {
  name: string;
  gesture: Gesture;
  checks: GestureCheck[];
  scales?: boolean;
  unpressedGlide?: boolean;
};

export const createLineCase = (
  pointer: PointerKind,
  name: string,
  checks: GestureCheck[],
): GestureCase => ({
  name,
  gesture: on(
    'line',
    drag(
      pointer,
      { x: 0, y: 0.3 },
      {
        to: { x: 0.12, y: 0.3 },
        stillMs: pointer === 'touch' ? grabMs : 0,
      },
    ),
  ),
  checks: [holds, goesOn, movesLine, ...checks],
  scales: checks.length === 0,
});

export const createLineBackCase = (pointer: PointerKind): GestureCase => ({
  name: 'The cursor line dragged back',
  gesture: on(
    'line',
    drag(
      pointer,
      { x: 0, y: 0.3 },
      {
        to: { x: -0.12, y: 0.3 },
        stillMs: pointer === 'touch' ? grabMs : 0,
      },
    ),
  ),
  checks: [holds, goesOn, movesLine],
});
