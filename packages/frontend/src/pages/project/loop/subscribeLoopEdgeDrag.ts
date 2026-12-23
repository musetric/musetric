import { type EngineRange, isLoopFixed } from '@musetric/engine';
import { createPointerDrag } from '@musetric/interaction';
import { engine } from '../../../engine/engine.js';
import { playHaptic } from '../haptics.js';
import { moveLoop } from './loopActions.js';
import { createLoopEdgePush } from './loopEdgePush.js';
import { getLoopPointerFrame } from './loopPointer.js';
import {
  getLoopEdgePreview,
  type LoopEdge,
  minLoopSeconds,
} from './loopRange.js';

const moveEdge = (
  range: EngineRange,
  edge: LoopEdge,
  frame: number,
): EngineRange => {
  const { sampleRate } = engine.opened;
  const { frameCount = 0 } = engine.store.get();
  const minFrames = minLoopSeconds * sampleRate;
  if (edge === 'to') {
    return {
      ...range,
      toFrame: Math.round(
        Math.min(frameCount, Math.max(range.fromFrame + minFrames, frame)),
      ),
    };
  }
  const fromFrame = Math.round(
    Math.max(0, Math.min(range.toFrame - minFrames, frame)),
  );
  return { ...range, fromFrame };
};

export const subscribeLoopEdgeDrag = (
  element: HTMLElement,
  edge: LoopEdge,
  area: HTMLElement,
): (() => void) => {
  let pinned = false;
  const moveTo = (clientX: number) => {
    const { range } = engine.store.get();
    if (!range) {
      return;
    }
    const frame = getLoopPointerFrame(area, clientX);
    const moved = moveEdge(range, edge, frame);
    const reached =
      (edge === 'to' ? moved.toFrame : moved.fromFrame) !== Math.round(frame);
    if (reached && !pinned) {
      playHaptic('detent');
    }
    pinned = reached;
    engine.player.setRange(moved);
  };
  const push = createLoopEdgePush(area, moveTo);
  const release = () => {
    push.stop();
    const { range } = engine.store.get();
    if (range) {
      moveLoop(
        range,
        getLoopEdgePreview(range, edge, engine.opened.sampleRate),
      );
    }
  };
  const drag = createPointerDrag(element, (press) => {
    press.stopPropagation();
    if (isLoopFixed(engine.store.get())) {
      return undefined;
    }
    pinned = false;
    playHaptic('grab');
    return {
      move: (event) => {
        push.move(event.clientX);
        moveTo(event.clientX);
      },
      end: release,
      cancel: release,
    };
  });
  return drag.dispose;
};
