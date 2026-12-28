import { isPlaying } from '@musetric/engine';
import { createFollowScrollController } from '@musetric/interaction';
import { engine } from '../../../engine/engine.js';
import { type SongLine } from './pieceLines.js';

const earlySeconds = 0.4;

export const followLines = (
  element: HTMLElement,
  lines: readonly SongLine[],
): (() => void) => {
  const findSungLine = () => {
    const { range } = engine.store.get();
    const { sampleRate } = engine.opened;
    const frame = engine.position.readClock();
    if (frame < (range?.fromFrame ?? 0)) {
      return lines.findIndex((line) => line.end > frame / sampleRate);
    }
    const seconds = frame / sampleRate + earlySeconds;
    return lines.findLastIndex((line) => line.start <= seconds);
  };
  const controller = createFollowScrollController({
    element,
    getActiveIndex: findSungLine,
    subscribeActiveIndex: (callback) => {
      let sung = findSungLine();
      return engine.position.subscribe(() => {
        const next = findSungLine();
        if (next !== sung) {
          sung = next;
          callback();
        }
      });
    },
    subscribeSeek: (callback) =>
      engine.seeks.subscribe((seekEvent) => {
        if (seekEvent.origin === 'player') {
          callback();
        }
      }),
    getLines: () => [...element.querySelectorAll('button')],
    isMoving: () => isPlaying(engine.store.get()),
    isDragging: () => false,
  });
  controller.reset();
  return controller.dispose;
};
