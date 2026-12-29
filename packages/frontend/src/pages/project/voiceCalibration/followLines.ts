import { isPlaying } from '@musetric/engine';
import { createFollowScrollController } from '@musetric/interaction';
import { engine } from '../../../engine/engine.js';
import { type SubtitleCursor } from '../subtitle/subtitleCursor.js';

export const followLines = (
  element: HTMLElement,
  content: HTMLElement,
  cursor: SubtitleCursor,
): (() => void) => {
  const controller = createFollowScrollController({
    element,
    content,
    getActiveIndex: cursor.getActiveSegmentIndex,
    subscribeActiveIndex: cursor.subscribeActiveSegmentIndex,
    subscribeSeek: (callback) =>
      engine.seeks.subscribe((seekEvent) => {
        if (seekEvent.origin === 'player') {
          callback();
        }
      }),
    getLines: () => [...content.querySelectorAll('button')],
    isMoving: () => isPlaying(engine.store.get()),
    isDragging: () => false,
  });
  controller.reset();
  return controller.dispose;
};
