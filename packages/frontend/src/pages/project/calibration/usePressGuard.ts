import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useLayoutEffect,
  useRef,
} from 'react';

const settleMs = 500;

export type PressGuard = {
  onPointerDown: (event: PointerEvent) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onClick: (event: MouseEvent) => void;
};

export const usePressGuard = (
  meaning: string,
  onPress: () => void,
): PressGuard => {
  const changedAtRef = useRef(0);
  const pressedAtRef = useRef<number>(undefined);

  useLayoutEffect(() => {
    changedAtRef.current = performance.now();
  }, [meaning]);

  return {
    onPointerDown: (event) => {
      pressedAtRef.current = event.timeStamp;
    },
    onKeyDown: (event) => {
      if (!event.repeat) {
        pressedAtRef.current = event.timeStamp;
      } else if (event.key === 'Enter') {
        event.preventDefault();
      }
    },
    onClick: (event) => {
      const pressedAt = pressedAtRef.current ?? event.timeStamp;
      pressedAtRef.current = undefined;
      if (pressedAt >= changedAtRef.current + settleMs) {
        onPress();
      }
    },
  };
};
