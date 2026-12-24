export type WheelAxis = 'x' | 'y';

export type ResolveWheelAxis = (event: WheelEvent) => WheelAxis | undefined;

export const resolveModifierAxis: ResolveWheelAxis = (event) => {
  if (event.shiftKey) return 'x';
  if (event.ctrlKey || event.metaKey) return 'y';
  return undefined;
};

const defaultLinePixels = 16;
const defaultPagePixels = 400;

const resolveWheelDelta = (
  event: WheelEvent,
  axis: WheelAxis,
  linePixels: number,
  pagePixels: number,
): number => {
  const { deltaMode, deltaX, deltaY } = event;
  const turnedSideways = axis === 'x' && Math.abs(deltaX) > Math.abs(deltaY);
  const delta = turnedSideways ? deltaX : deltaY;
  if (deltaMode === 1) return delta * linePixels;
  if (deltaMode === 2) return delta * pagePixels;
  return delta;
};

export type CreateWheelHandlerOptions = {
  resolveAxis?: ResolveWheelAxis;
  readPinchScale?: (event: WheelEvent) => number | undefined;
  linePixels?: number;
  pagePixels?: number;
};

export type WheelHandler = {
  dispose: () => void;
};

export type WheelUpdate = {
  axis: WheelAxis;
  delta: number;
  pinchScale: number | undefined;
  clientX: number;
  clientY: number;
};

export const createWheelHandler = (
  element: HTMLElement,
  onWheel: (update: WheelUpdate) => void,
  options: CreateWheelHandlerOptions = {},
): WheelHandler => {
  const resolveAxis = options.resolveAxis ?? resolveModifierAxis;
  const linePixels = options.linePixels ?? defaultLinePixels;
  const pagePixels = options.pagePixels ?? defaultPagePixels;

  const handleWheel = (event: WheelEvent) => {
    const axis = resolveAxis(event);
    if (axis === undefined) return;
    event.preventDefault();
    onWheel({
      axis,
      delta: resolveWheelDelta(event, axis, linePixels, pagePixels),
      pinchScale: options.readPinchScale?.(event),
      clientX: event.clientX,
      clientY: event.clientY,
    });
  };

  element.addEventListener('wheel', handleWheel, { passive: false });

  return {
    dispose: () => {
      element.removeEventListener('wheel', handleWheel);
    },
  };
};
