import { type SubtitleWordRef } from '../loop/loopRange.js';
import { dragSlop } from './subtitleWordDrag.js';
import { findTappedSubtitleWord } from './subtitleWordHit.js';

type Press = {
  word: SubtitleWordRef | undefined;
  pointerType: string;
  clientX: number;
  clientY: number;
};

const isMouseDrag = (press: Press, click: MouseEvent) =>
  press.pointerType === 'mouse' &&
  Math.hypot(click.clientX - press.clientX, click.clientY - press.clientY) >
    dragSlop;

export const subscribeSubtitleWordTap = (
  element: HTMLElement,
  onTap: (word: SubtitleWordRef) => void,
): (() => void) => {
  const listening = new AbortController();
  const { signal } = listening;
  let lastPress: Press | undefined = undefined;

  element.addEventListener(
    'pointerdown',
    (event) => {
      lastPress = {
        word: findTappedSubtitleWord(element, event),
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
      const word = press ? press.word : findTappedSubtitleWord(element, event);
      if (word) {
        onTap(word);
      }
    },
    { signal },
  );

  return () => {
    listening.abort();
  };
};
