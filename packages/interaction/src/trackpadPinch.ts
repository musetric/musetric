const pinchDeltaUnit = 100;

export type TrackpadPinch = {
  isOpen: () => boolean;
  readScale: (event: WheelEvent) => number | undefined;
  dispose: () => void;
};

type ControlKey = 'up' | 'down' | 'unknown';

export const createTrackpadPinch = (onEnd: () => void): TrackpadPinch => {
  const listening = new AbortController();
  const options = { capture: true, signal: listening.signal };
  let controlKey: ControlKey = 'unknown';
  let gestureOpen = false;

  const watchControlKey = (event: KeyboardEvent | PointerEvent) => {
    if (event.ctrlKey) {
      controlKey = 'down';
    } else {
      controlKey = document.hasFocus() ? 'up' : 'unknown';
    }
  };
  window.addEventListener('keydown', watchControlKey, options);
  window.addEventListener('keyup', watchControlKey, options);
  window.addEventListener('pointermove', watchControlKey, options);
  window.addEventListener('pointerdown', watchControlKey, options);
  window.addEventListener(
    'blur',
    () => {
      controlKey = 'unknown';
    },
    options,
  );

  window.addEventListener(
    'gesturestart',
    () => {
      gestureOpen = true;
    },
    options,
  );
  window.addEventListener(
    'gestureend',
    () => {
      gestureOpen = false;
      onEnd();
    },
    options,
  );

  const readWebkitScale = (deltaY: number): number | undefined => {
    const scale = 1 - deltaY / pinchDeltaUnit;
    return scale > 0 ? scale : undefined;
  };
  const readChromiumScale = (deltaY: number): number | undefined =>
    controlKey === 'up' && deltaY % 1 !== 0
      ? Math.exp(-deltaY / pinchDeltaUnit)
      : undefined;

  return {
    isOpen: () => gestureOpen,
    readScale: (event) => {
      const { ctrlKey, deltaMode, deltaY } = event;
      if (!ctrlKey || controlKey === 'down' || deltaMode !== 0) {
        return undefined;
      }
      return gestureOpen ? readWebkitScale(deltaY) : readChromiumScale(deltaY);
    },
    dispose: () => {
      listening.abort();
    },
  };
};
