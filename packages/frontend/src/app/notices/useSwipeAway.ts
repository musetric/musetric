import { type HTMLAttributes, type PointerEvent, useRef } from 'react';

const startsAt = 8;
const awayAside = 70;
const awayUp = 34;

const move = (element: HTMLElement, x: number, y: number) => {
  element.style.transform = x || y ? `translate(${x}px, ${y}px)` : '';
  element.style.transition = x || y ? 'none' : 'transform 0.2s';
};

type Swipe = {
  x: number;
  y: number;
  moved: boolean;
};

export type SwipeAwayOptions = {
  asideOnly: boolean;
  onAway: () => void;
};

export type SwipeAway = Pick<
  HTMLAttributes<HTMLDivElement>,
  | 'onPointerDown'
  | 'onPointerMove'
  | 'onPointerUp'
  | 'onPointerCancel'
  | 'onClickCapture'
>;

export const useSwipeAway = (options: SwipeAwayOptions): SwipeAway => {
  const { asideOnly, onAway } = options;
  const swipeRef = useRef<Swipe>(undefined);
  const draggedRef = useRef(false);

  const readWay = (swipe: Swipe, event: PointerEvent) => ({
    aside: event.clientX - swipe.x,
    up: asideOnly ? 0 : Math.min(0, event.clientY - swipe.y),
  });

  return {
    onPointerDown: (event) => {
      draggedRef.current = false;
      if (event.isPrimary && event.button === 0) {
        swipeRef.current = {
          x: event.clientX,
          y: event.clientY,
          moved: false,
        };
      }
    },
    onPointerMove: (event) => {
      if (event.buttons === 0) {
        swipeRef.current = undefined;
      }
      const { current: swipe } = swipeRef;
      if (!swipe) {
        return;
      }
      const { aside, up } = readWay(swipe, event);
      if (!swipe.moved && Math.max(Math.abs(aside), -up) < startsAt) {
        return;
      }
      if (!swipe.moved) {
        swipe.moved = true;
        draggedRef.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      move(event.currentTarget, aside, up);
    },
    onPointerUp: (event) => {
      const { current: swipe } = swipeRef;
      swipeRef.current = undefined;
      if (!swipe?.moved) {
        return;
      }
      const { aside, up } = readWay(swipe, event);
      move(event.currentTarget, 0, 0);
      if (Math.abs(aside) >= awayAside || -up >= awayUp) {
        onAway();
      }
    },
    onPointerCancel: (event) => {
      swipeRef.current = undefined;
      move(event.currentTarget, 0, 0);
    },
    onClickCapture: (event) => {
      if (draggedRef.current) {
        draggedRef.current = false;
        event.stopPropagation();
      }
    },
  };
};
