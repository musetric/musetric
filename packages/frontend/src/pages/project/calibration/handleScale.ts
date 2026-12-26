import { type PointerDragSession } from '@musetric/interaction';
import { playCrossedTick, playHaptic } from '../haptics.js';
import { createSlowFinger, type Handled } from './slowFinger.js';

const knobReachPixels = 18;
const markReachPixels = 16;
const besideKnobPixels = 8;

export type HandleScale = {
  min: number;
  max: number;
  ticks: { small: number; medium: number; large: number };
  labels: readonly number[];
  mark?: { value: number; label: string };
};

export type HandleHold = {
  unitsPerPixel: number;
  onMark?: boolean;
  readHandled: () => Handled | undefined;
  onTurn: (value: number) => void;
  onLift?: () => void;
};

export const holdHandle = (
  press: PointerEvent,
  scale: HandleScale,
  hold: HandleHold,
): PointerDragSession => {
  const { min, max, ticks } = scale;
  const { unitsPerPixel, onMark = false, readHandled, onTurn, onLift } = hold;
  const finger = createSlowFinger({
    min,
    max,
    unitsPerPixel,
    onMark,
    readHandled,
  });
  let turned: number | undefined = undefined;
  return {
    move: (event) => {
      const next = finger.move(event.clientX - press.clientX, event.timeStamp);
      if (next === undefined || next === turned) {
        return;
      }
      const from = turned;
      turned = next;
      if (from === undefined) {
        return;
      }
      if (next === readHandled()?.mark) {
        playHaptic('detent');
      } else {
        playCrossedTick(
          from,
          next,
          ticks.small,
          (tick) => tick % ticks.large === 0,
        );
      }
      onTurn(Math.round(next));
    },
    end: () => {
      if (turned === undefined) {
        onLift?.();
      }
    },
  };
};

export type RailPoint = { x: number; width: number };

export type RailPress = {
  value: number;
  onMark?: boolean;
  liftTo?: number;
};

export const pressRail = (
  scale: HandleScale,
  value: number,
  rail: RailPoint,
): RailPress => {
  const { min, max } = scale;
  const { x, width } = rail;
  const mark = scale.mark?.value;
  const toPixels = (at: number) => ((at - min) / (max - min)) * width;
  const fromKnob = Math.abs(x - toPixels(value));
  const fromMark = mark === undefined ? Infinity : Math.abs(x - toPixels(mark));
  if (fromKnob <= knobReachPixels) {
    const isMarkMeant =
      mark !== undefined &&
      (fromMark < fromKnob ||
        Math.abs(toPixels(mark) - toPixels(value)) <= besideKnobPixels);
    return { value, liftTo: isMarkMeant ? mark : undefined };
  }
  if (mark !== undefined && fromMark < markReachPixels) {
    return { value: mark, onMark: true };
  }
  const pressed = min + (x / width) * (max - min);
  return { value: Math.round(Math.max(min, Math.min(max, pressed))) };
};
