import { type GestureAction, type GestureRun } from '../gestureRun.js';

const lateLimitMs = 100;

export const isLateFlick = (
  action: GestureAction,
  inputs: GestureRun['inputs'],
) => {
  if (action.kind !== 'drag' || action.durationMs === 0 || action.stayMs > 0) {
    return false;
  }
  const pressed = inputs.find((input) => input.type === 'pointerdown');
  const released = inputs.findLast((input) => input.type === 'pointerup');
  if (!pressed || !released) {
    return false;
  }
  const plannedMs = action.stillMs + action.durationMs;
  return released.at - pressed.at > plannedMs + lateLimitMs;
};
