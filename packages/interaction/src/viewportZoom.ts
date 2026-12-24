import { type GestureAxis } from './multiPointerGesture.js';
import { type PointerInputType } from './pointerType.js';
import { createTrackpadPinch } from './trackpadPinch.js';
import {
  getViewportPointAnchorRatio,
  type ViewportAxisSizes,
} from './viewportGeometry.js';
import {
  type ActiveZoom,
  type ViewportGestureOptions,
} from './viewportGestureState.js';
import {
  panViewportState,
  type ViewportState,
  zoomViewportState,
} from './viewportState.js';
import {
  createWheelHandler,
  resolveModifierAxis,
  type WheelHandler,
  type WheelUpdate,
} from './wheel.js';

const scaleAnchorRatio = 0.5;
const wheelEndMs = 160;

export type ViewportZoomPoint = {
  axis: GestureAxis;
  pointerType: PointerInputType;
  clientX: number;
  clientY: number;
};

export type ViewportZoom = {
  apply: (zoom: ActiveZoom, scale: number, moved?: number) => void;
  isOnScale: (point: ViewportZoomPoint) => boolean;
  getAnchorRatio: (
    state: ViewportState,
    point: ViewportZoomPoint,
  ) => number | undefined;
};

export const createViewportZoom = (
  options: ViewportGestureOptions,
  axisSizes: ViewportAxisSizes,
): ViewportZoom => {
  const { element, applyState } = options;

  const isOnScale = (point: ViewportZoomPoint): boolean =>
    point.axis === 'y' &&
    point.pointerType === 'mouse' &&
    options.isOnScale?.(point.clientX) === true;

  return {
    apply: (zoom, scale, moved = 0) => {
      const { state } = zoomViewportState({
        state: zoom.startState,
        anchorRatio: zoom.anchorRatio,
        scale,
      });
      const viewportSize = axisSizes.get(zoom.axis);
      if (state.kind === 'position' || moved === 0 || viewportSize <= 0) {
        applyState(state, 'zoom');
        return;
      }
      applyState(
        panViewportState({ state, delta: moved, viewportSize }).state,
        'zoom',
      );
    },
    isOnScale,
    getAnchorRatio: (state, point) =>
      isOnScale(point)
        ? scaleAnchorRatio
        : getViewportPointAnchorRatio({ element, state, ...point }),
  };
};

export type ViewportWheelOptions = {
  gesture: ViewportGestureOptions;
  zoom: ViewportZoom;
  zoomSensitivity: number;
  onWheel: () => void;
};

export const createViewportWheel = (
  options: ViewportWheelOptions,
): WheelHandler => {
  const { gesture, zoom, zoomSensitivity, onWheel } = options;
  const { element, readState, readWheelAnchorRatio, onWheelEnd } = gesture;
  let end: ReturnType<typeof setTimeout> | undefined = undefined;
  let zooming = false;

  const finish = () => {
    clearTimeout(end);
    if (!zooming) return;
    zooming = false;
    onWheelEnd?.();
  };
  const trackpadPinch = createTrackpadPinch(finish);

  const handleWheel = (event: WheelUpdate) => {
    onWheel();
    const state = readState(event.axis);
    if (!state) return;
    const anchorRatio =
      state.kind === 'position' && readWheelAnchorRatio
        ? readWheelAnchorRatio(state)
        : zoom.getAnchorRatio(state, { ...event, pointerType: 'mouse' });
    if (anchorRatio === undefined) return;

    zoom.apply(
      { axis: event.axis, anchorRatio, startState: state },
      event.pinchScale ?? Math.exp(-event.delta * zoomSensitivity),
    );
    zooming = true;
    clearTimeout(end);
    if (!trackpadPinch.isOpen()) {
      end = setTimeout(finish, wheelEndMs);
    }
  };

  const wheel = createWheelHandler(element, handleWheel, {
    readPinchScale: trackpadPinch.readScale,
    resolveAxis: (event) =>
      resolveModifierAxis(event) ??
      (gesture.isOnScale?.(event.clientX) ? 'y' : undefined),
  });

  return {
    dispose: () => {
      clearTimeout(end);
      trackpadPinch.dispose();
      wheel.dispose();
    },
  };
};
