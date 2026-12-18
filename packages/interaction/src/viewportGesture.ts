import { createInertialDragPhysics } from './inertialDrag.js';
import { createInertiaRunner, type InertiaRunner } from './inertiaRunner.js';
import {
  createMultiPointerGesture,
  type GestureAxis,
  type GestureModifiers,
  type GesturePanEnd,
  type GesturePanStart,
  type GesturePanUpdate,
  type GesturePinchStart,
  type GesturePinchUpdate,
} from './multiPointerGesture.js';
import { createPointerDrag } from './pointerDrag.js';
import {
  getViewportCoordinateAnchorRatio,
  getViewportDragZoomScale,
  getViewportPointAnchorRatio,
  observeViewportAxisSizes,
} from './viewportGeometry.js';
import {
  type ActiveDragZoom,
  type ActivePan,
  type ActivePinchZoom,
  type ActiveZoom,
  type ViewportGesture,
  type ViewportGestureMode,
  type ViewportGestureOptions,
} from './viewportGestureState.js';
import {
  panViewportState,
  type ViewportState,
  zoomViewportState,
} from './viewportState.js';
import { createWheelHandler, type WheelUpdate } from './wheel.js';

const isZoomDragModifier = (modifiers: GestureModifiers): boolean =>
  modifiers.shiftKey || modifiers.ctrlKey || modifiers.metaKey;

export const createViewportGesture = (
  options: ViewportGestureOptions,
): ViewportGesture => {
  const {
    element,
    readState,
    applyState,
    setFreeze,
    onGlide,
    readWheelAnchorRatio,
    zoomSensitivity = 0.002,
  } = options;
  const physics = createInertialDragPhysics();
  let mode: ViewportGestureMode = 'idle';
  let pointerFrozen = false;
  let activePan: ActivePan | undefined = undefined;
  let activePinchZoom: ActivePinchZoom | undefined = undefined;
  let activeDragZoom: ActiveDragZoom | undefined = undefined;
  let inertiaRunner: InertiaRunner<GestureAxis> | undefined = undefined;
  const axisSizes = observeViewportAxisSizes(element);

  const freeze = () => {
    if (pointerFrozen) return;
    pointerFrozen = true;
    setFreeze(true);
  };

  const releaseFrozen = () => {
    if (!pointerFrozen) return;
    pointerFrozen = false;
    setFreeze(false);
  };

  const getStateAnchorRatio = (
    state: ViewportState,
    axis: GestureAxis,
    coordinate: number,
  ): number | undefined =>
    getViewportCoordinateAnchorRatio(element, state, axis, coordinate);

  const getPointAnchorRatio = (
    state: ViewportState,
    axis: GestureAxis,
    clientX: number,
    clientY: number,
  ): number | undefined =>
    getViewportPointAnchorRatio({ element, state, axis, clientX, clientY });

  const applyPan = (pan: ActivePan, delta: number): boolean => {
    const viewportSize = axisSizes.get(pan.axis);
    if (viewportSize <= 0) return true;
    const result = panViewportState({ state: pan.state, delta, viewportSize });
    pan.state = result.state;
    applyState(result.state);
    return result.clamped;
  };

  const applyZoom = (zoom: ActiveZoom, scale: number) => {
    const result = zoomViewportState({
      state: zoom.startState,
      anchorRatio: zoom.anchorRatio,
      scale,
    });
    applyState(result.state);
  };

  const clearActiveGesture = () => {
    activePan = undefined;
    activePinchZoom = undefined;
    activeDragZoom = undefined;
  };

  const stopInertia = () => {
    if (!inertiaRunner) return;
    inertiaRunner.stop(false);
    inertiaRunner = undefined;
    if (mode === 'pan-inertia') {
      mode = 'idle';
    }
    activePan = undefined;
    onGlide?.(undefined);
  };

  const readGlideEnd = (pan: ActivePan, distance: number): ViewportState => {
    const viewportSize = axisSizes.get(pan.axis);
    if (viewportSize <= 0) return pan.state;
    return panViewportState({ state: pan.state, delta: distance, viewportSize })
      .state;
  };

  const startPanInertia = (axis: GestureAxis, velocity: number) => {
    mode = 'pan-inertia';
    inertiaRunner = createInertiaRunner(physics, {
      onUpdate: (info) => {
        if (mode !== 'pan-inertia' || !activePan || activePan.axis !== axis) {
          return true;
        }

        return applyPan(activePan, info.delta);
      },
      onEnd: () => {
        inertiaRunner = undefined;
        mode = 'idle';
        activePan = undefined;
        releaseFrozen();
      },
    });
    const runner = inertiaRunner;
    runner.start(velocity, axis, performance.now());
    if (activePan) {
      onGlide?.(readGlideEnd(activePan, runner.readDistance()));
    }
  };

  const startPan = (event: GesturePanStart) => {
    const state = readState(event.axis);
    if (!state) {
      activePan = undefined;
      mode = 'idle';
      return;
    }

    activePan = {
      axis: event.axis,
      state,
    };
    mode = 'pan';
  };

  const startDragZoom = (event: GesturePanStart) => {
    const state = readState(event.axis);
    if (!state) {
      activeDragZoom = undefined;
      mode = 'idle';
      return;
    }

    const anchorRatio = getPointAnchorRatio(
      state,
      event.axis,
      event.startClientX,
      event.startClientY,
    );
    if (anchorRatio === undefined) {
      activeDragZoom = undefined;
      mode = 'idle';
      return;
    }

    activeDragZoom = {
      axis: event.axis,
      anchorRatio,
      startState: state,
      totalDelta: 0,
    };
    mode = 'drag-zoom';
  };

  const handlePanStart = (event: GesturePanStart) => {
    stopInertia();
    if (isZoomDragModifier(event.modifiers)) {
      startDragZoom(event);
    } else {
      startPan(event);
    }
    freeze();
  };

  const handlePanUpdate = (event: GesturePanUpdate) => {
    if (mode === 'pan' && activePan && activePan.axis === event.axis) {
      applyPan(activePan, event.delta);
      return;
    }

    if (
      mode === 'drag-zoom' &&
      activeDragZoom &&
      activeDragZoom.axis === event.axis
    ) {
      activeDragZoom.totalDelta += event.delta;
      applyZoom(
        activeDragZoom,
        getViewportDragZoomScale(
          activeDragZoom.axis,
          activeDragZoom.totalDelta,
          zoomSensitivity,
        ),
      );
      return;
    }

    if (mode === 'held') return;
    event.stop();
  };

  const handlePanEnd = (event: GesturePanEnd) => {
    if (mode === 'pan' && activePan && activePan.axis === event.axis) {
      if (Math.abs(event.velocity) >= physics.inertiaMinimumVelocity) {
        startPanInertia(event.axis, event.velocity);
        return;
      }

      activePan = undefined;
    }

    if (mode === 'drag-zoom') {
      activeDragZoom = undefined;
    }

    mode = 'idle';
    releaseFrozen();
  };

  const handlePanAbort = () => {
    mode = 'idle';
    clearActiveGesture();
    releaseFrozen();
  };

  const handlePinchStart = (event: GesturePinchStart) => {
    stopInertia();
    const state = readState(event.axis);
    if (!state) {
      activePinchZoom = undefined;
      mode = 'idle';
      return;
    }

    const anchorRatio = getStateAnchorRatio(
      state,
      event.axis,
      event.startCenter,
    );
    if (anchorRatio === undefined) {
      activePinchZoom = undefined;
      mode = 'idle';
      return;
    }

    activePinchZoom = {
      axis: event.axis,
      anchorRatio,
      startSpread: event.startSpread,
      startState: state,
    };
    mode = 'pinch-zoom';
    freeze();
  };

  const handlePinchUpdate = (event: GesturePinchUpdate) => {
    if (
      mode !== 'pinch-zoom' ||
      !activePinchZoom ||
      activePinchZoom.axis !== event.axis
    ) {
      return;
    }

    applyZoom(activePinchZoom, event.spread / activePinchZoom.startSpread);
  };

  const handlePinchEnd = () => {
    mode = 'idle';
    activePinchZoom = undefined;
    releaseFrozen();
  };

  const handleWheel = (event: WheelUpdate) => {
    if (inertiaRunner) {
      stopInertia();
      releaseFrozen();
    }
    const state = readState(event.axis);
    if (!state) return;
    const anchorRatio =
      state.kind === 'position' && readWheelAnchorRatio
        ? readWheelAnchorRatio(state)
        : getPointAnchorRatio(state, event.axis, event.clientX, event.clientY);
    if (anchorRatio === undefined) return;

    applyZoom(
      {
        axis: event.axis,
        anchorRatio,
        startState: state,
      },
      Math.exp(-event.delta * zoomSensitivity),
    );
  };

  const press = createPointerDrag(element, () => {
    stopInertia();
    freeze();
    const release = () => {
      if (mode === 'idle' && !inertiaRunner) {
        releaseFrozen();
      }
    };
    return { end: release, cancel: release };
  });

  const multiPointer = createMultiPointerGesture({
    element,
    createVelocityTracker: physics.createVelocityTracker,
    onPanStart: handlePanStart,
    onPanUpdate: handlePanUpdate,
    onPanEnd: handlePanEnd,
    onPanAbort: handlePanAbort,
    onPinchStart: handlePinchStart,
    onPinchUpdate: handlePinchUpdate,
    onPinchEnd: handlePinchEnd,
  });
  const wheel = createWheelHandler(element, handleWheel);

  const abort = () => {
    stopInertia();
    multiPointer.stop();
    mode = 'idle';
    clearActiveGesture();
    releaseFrozen();
  };

  const endAxis = (axis: GestureAxis) => {
    if (mode === 'pan-inertia' && activePan?.axis === axis) {
      stopInertia();
      releaseFrozen();
      return;
    }
    if (
      (mode === 'pan' && activePan?.axis === axis) ||
      (mode === 'drag-zoom' && activeDragZoom?.axis === axis) ||
      (mode === 'pinch-zoom' && activePinchZoom?.axis === axis)
    ) {
      clearActiveGesture();
      mode = 'held';
    }
  };

  return {
    abort,
    endAxis,
    dispose: () => {
      abort();
      axisSizes.dispose();
      multiPointer.dispose();
      wheel.dispose();
      press.dispose();
    },
  };
};
