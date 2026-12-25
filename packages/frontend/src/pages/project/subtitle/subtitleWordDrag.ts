import { type api } from '@musetric/api';
import { blockNextClick } from '@musetric/interaction';
import { engine } from '../../../engine/engine.js';
import { playHaptic } from '../haptics.js';
import { isSameWord, type SubtitleWordRef } from '../loop/loopRange.js';
import { type PieceEdge } from '../piece/pieceModel.js';
import { createSubtitleEdgeScroll } from './subtitleEdgeScroll.js';
import { getSubtitleLoopEdges } from './subtitleLoopBands.js';
import { type GrabbedEdge, type SubtitlePieces } from './subtitlePieces.js';
import {
  findSubtitleLoopEdgeFromTarget,
  findSubtitleWordAt,
  findSubtitleWordElement,
  findSubtitleWordFromTarget,
} from './subtitleWordHit.js';

const longPressMs = 350;
export const dragSlop = 6;
const holdSlop = 12;

const findTouch = (touches: TouchList, identifier: number | undefined) =>
  Array.from(touches).find((touch) => touch.identifier === identifier);

export type SubtitleWordDrag = {
  isActive: () => boolean;
  dispose: () => void;
};

type Press = {
  pointerId: number;
  pointerType: string;
  touchId?: number;
  clientX: number;
  clientY: number;
  anchor: SubtitleWordRef;
  current: SubtitleWordRef;
  grabbed: GrabbedEdge | undefined;
  timer?: ReturnType<typeof setTimeout>;
};

type Drag = {
  pointerId: number;
  locked: boolean;
  touchId?: number;
  touchSeen: boolean;
  clientX: number;
  clientY: number;
  offsetX: number;
  offsetY: number;
  anchor: SubtitleWordRef;
  current: SubtitleWordRef;
  grabbed: GrabbedEdge | undefined;
};

export const createSubtitleWordDrag = (
  element: HTMLElement,
  subtitle: readonly api.subtitle.Segment[],
  pieces: SubtitlePieces,
): SubtitleWordDrag => {
  let press: Press | undefined = undefined;
  let drag: Drag | undefined = undefined;
  let listening: AbortController | undefined = undefined;

  const select = () => {
    if (!drag) {
      return;
    }
    const current = findSubtitleWordAt(
      element,
      drag.clientX + drag.offsetX,
      drag.clientY + drag.offsetY,
    );
    if (current && !isSameWord(current, drag.current)) {
      drag.current = current;
      pieces.select(drag.anchor, current, drag.grabbed);
    }
  };

  const edgeScroll = createSubtitleEdgeScroll(element, select);

  const clearPress = () => {
    clearTimeout(press?.timer);
    press = undefined;
  };

  const stopListening = () => {
    listening?.abort();
    listening = undefined;
  };

  const grabEdge = (edge: PieceEdge) => {
    const { range } = engine.store.get();
    const edges =
      range && getSubtitleLoopEdges(subtitle, range, engine.opened.sampleRate);
    if (!edges) {
      return undefined;
    }
    const [word, anchor] =
      edge === 'from' ? [edges.first, edges.last] : [edges.last, edges.first];
    return { anchor, grabbed: { edge, word, range } };
  };

  const getGrabOffset = (value: Press) => {
    const word = value.grabbed
      ? findSubtitleWordElement(element, value.current)
      : undefined;
    if (!word) {
      return { offsetX: 0, offsetY: 0 };
    }
    const rect = word.getBoundingClientRect();
    return {
      offsetX: rect.left + rect.width / 2 - value.clientX,
      offsetY: rect.top + rect.height / 2 - value.clientY,
    };
  };

  const start = () => {
    if (!press) {
      return;
    }
    const { pointerId, pointerType, touchId, clientX, clientY } = press;
    const { anchor, current, grabbed } = press;
    const offset = getGrabOffset(press);
    clearPress();
    if (!pieces.isMovable()) {
      return;
    }
    const locked = pointerType !== 'mouse';
    drag = {
      pointerId,
      locked,
      touchId,
      touchSeen: false,
      clientX,
      clientY,
      ...offset,
      anchor,
      current,
      grabbed,
    };
    if (locked) {
      element.style.overflow = 'hidden';
      playHaptic('grab');
    }
    edgeScroll.begin(clientY);
    pieces.select(anchor, current, grabbed);
  };

  const moveTo = (clientX: number, clientY: number) => {
    if (!drag) {
      return;
    }
    drag.clientX = clientX;
    drag.clientY = clientY;
    edgeScroll.move(clientY);
    select();
  };

  const finish = () => {
    if (!drag) {
      return;
    }
    const { anchor, current, grabbed, locked } = drag;
    if (locked) {
      element.style.overflow = '';
    }
    drag = undefined;
    edgeScroll.stop();
    stopListening();
    pieces.drop(anchor, current, grabbed);
    blockNextClick(element);
  };

  const handlePointerMove = (event: PointerEvent) => {
    if (drag) {
      if (drag.pointerId === event.pointerId) {
        moveTo(event.clientX, event.clientY);
      }
      return;
    }
    if (press?.pointerId !== event.pointerId) {
      return;
    }
    const moved = Math.hypot(
      event.clientX - press.clientX,
      event.clientY - press.clientY,
    );
    if (press.timer === undefined) {
      if (moved > dragSlop) {
        start();
        moveTo(event.clientX, event.clientY);
      }
      return;
    }
    if (moved > holdSlop) {
      clearPress();
      stopListening();
    }
  };

  const handlePointerEnd = (event: PointerEvent) => {
    if (drag) {
      const cancelledWhileTouching =
        event.type === 'pointercancel' && drag.touchSeen;
      if (drag.pointerId === event.pointerId && !cancelledWhileTouching) {
        finish();
      }
      return;
    }
    if (press?.pointerId === event.pointerId) {
      clearPress();
      stopListening();
    }
  };

  const handleTouchMove = (event: TouchEvent) => {
    if (!drag) {
      return;
    }
    if (event.cancelable) {
      event.preventDefault();
    }
    const touch = findTouch(event.changedTouches, drag.touchId);
    if (touch) {
      drag.touchSeen = true;
      moveTo(touch.clientX, touch.clientY);
    }
  };

  const handleTouchEnd = (event: TouchEvent) => {
    if (drag) {
      if (findTouch(event.changedTouches, drag.touchId)) {
        finish();
      }
      return;
    }
    if (press && findTouch(event.changedTouches, press.touchId)) {
      clearPress();
      stopListening();
    }
  };

  const handlePointerDown = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0) {
      return;
    }
    finish();
    const edge = findSubtitleLoopEdgeFromTarget(event.target);
    const grab = edge ? grabEdge(edge) : undefined;
    const grabbed = grab?.grabbed;
    const anchor =
      grab?.anchor ??
      findSubtitleWordFromTarget(event.target, event.clientX, event.clientY);
    if (!anchor) {
      return;
    }
    clearPress();
    press = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      clientX: event.clientX,
      clientY: event.clientY,
      anchor,
      current: grabbed?.word ?? anchor,
      grabbed,
      timer:
        grabbed || event.pointerType === 'mouse'
          ? undefined
          : setTimeout(start, longPressMs),
    };
    stopListening();
    listening = new AbortController();
    const { signal } = listening;
    document.addEventListener('pointermove', handlePointerMove, { signal });
    document.addEventListener('pointerup', handlePointerEnd, { signal });
    document.addEventListener('pointercancel', handlePointerEnd, { signal });
  };

  const handleTouchStart = (event: TouchEvent) => {
    if (
      press &&
      press.touchId === undefined &&
      event.changedTouches.length > 0
    ) {
      press.touchId = event.changedTouches[0].identifier;
    }
  };

  const handleContextMenu = (event: MouseEvent) => {
    if (drag || press) {
      event.preventDefault();
    }
  };

  const lifecycle = new AbortController();
  window.addEventListener('blur', finish, { signal: lifecycle.signal });
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden) {
        finish();
      }
    },
    { signal: lifecycle.signal },
  );
  element.addEventListener('pointerdown', handlePointerDown);
  element.addEventListener('touchstart', handleTouchStart, { passive: true });
  element.addEventListener('touchmove', handleTouchMove, { passive: false });
  element.addEventListener('touchend', handleTouchEnd);
  element.addEventListener('touchcancel', handleTouchEnd);
  element.addEventListener('scroll', select, { passive: true });
  element.addEventListener('contextmenu', handleContextMenu);

  return {
    isActive: () => drag !== undefined,
    dispose: () => {
      lifecycle.abort();
      clearPress();
      stopListening();
      edgeScroll.stop();
      if (drag?.locked) {
        element.style.overflow = '';
      }
      drag = undefined;
      element.removeEventListener('pointerdown', handlePointerDown);
      element.removeEventListener('touchstart', handleTouchStart);
      element.removeEventListener('touchmove', handleTouchMove);
      element.removeEventListener('touchend', handleTouchEnd);
      element.removeEventListener('touchcancel', handleTouchEnd);
      element.removeEventListener('scroll', select);
      element.removeEventListener('contextmenu', handleContextMenu);
    },
  };
};
