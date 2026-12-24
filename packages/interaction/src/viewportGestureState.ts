import { type GestureAxis } from './multiPointerGesture.js';
import {
  type ViewportPositionState,
  type ViewportState,
} from './viewportState.js';

export type ViewportMovement = 'pan' | 'zoom';

export type ViewportGestureOptions = {
  element: HTMLElement;
  readState: (axis: GestureAxis) => ViewportState | undefined;
  applyState: (state: ViewportState, movement: ViewportMovement) => void;
  setFreeze: (freeze: boolean) => void;
  onWheelEnd?: () => void;
  isOnScale?: (clientX: number) => boolean;
  readWheelAnchorRatio?: (state: ViewportPositionState) => number;
  zoomSensitivity?: number;
};

export type ViewportGesture = {
  abort: () => void;
  endAxis: (axis: GestureAxis) => void;
  dispose: () => void;
};

export type ActivePan = {
  axis: GestureAxis;
  state: ViewportState;
};

export type ActiveZoom = {
  axis: GestureAxis;
  anchorRatio: number;
  startState: ViewportState;
};

export type ActivePinchZoom = ActiveZoom & {
  startCenter: number;
  startSpread: number;
};

export type ActiveDragZoom = ActiveZoom & {
  totalDelta: number;
};

export type ViewportGestureMode =
  'idle' | 'pan' | 'pan-inertia' | 'pinch-zoom' | 'drag-zoom' | 'held';
