import { dragSlop } from './subtitleWordDrag.js';
import { findSubtitleTap, type SubtitleTap } from './subtitleWordHit.js';

type Press = {
  tap: SubtitleTap | undefined;
  pointerType: string;
  clientX: number;
  clientY: number;
};

const isMouseDrag = (press: Press, click: MouseEvent) =>
  press.pointerType === 'mouse' &&
  Math.hypot(click.clientX - press.clientX, click.clientY - press.clientY) >
    dragSlop;

export const subscribeSubtitleTap = (
  element: HTMLElement,
  onTap: (tap: SubtitleTap) => void,
): (() => void) => {
  const listening = new AbortController();
  const { signal } = listening;
  let lastPress: Press | undefined = undefined;

  element.addEventListener(
    'pointerdown',
    (event) => {
      lastPress = {
        tap: findSubtitleTap(element, event),
        pointerType: event.pointerType,
        clientX: event.clientX,
        clientY: event.clientY,
      };
    },
    { signal },
  );
  element.addEventListener(
    'click',
    (event) => {
      const press = event.detail > 0 ? lastPress : undefined;
      if (press && isMouseDrag(press, event)) {
        return;
      }
      const tap = press ? press.tap : findSubtitleTap(element, event);
      if (tap) {
        onTap(tap);
      }
    },
    { signal },
  );

  return () => {
    listening.abort();
  };
};
