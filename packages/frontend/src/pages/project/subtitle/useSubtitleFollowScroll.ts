import { type api } from '@musetric/api';
import { isPlaying, isRecording } from '@musetric/engine';
import {
  createFollowScrollController,
  type FollowScrollController,
  type TopLine,
} from '@musetric/interaction';
import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { getWord } from '../loop/loopRange.js';
import { type SubtitleCursor } from './subtitleCursor.js';
import { type SubtitlePieces } from './subtitlePieces.js';
import { getSubtitleSeekFrameIndex } from './subtitleSeek.js';
import { createSubtitleWordDrag } from './subtitleWordDrag.js';
import { subscribeSubtitleWordTap } from './subtitleWordTap.js';

export type SubtitleFollowScrollOptions = {
  subtitle: api.subtitle.Segment[];
  subtitleCursor: SubtitleCursor;
  subtitleListRef: RefObject<HTMLDivElement | null>;
  pieces: SubtitlePieces;
  topLine: TopLine;
};

export const useSubtitleFollowScroll = (
  options: SubtitleFollowScrollOptions,
) => {
  const { subtitle, subtitleCursor, subtitleListRef, pieces, topLine } =
    options;
  const controllerRef = useRef<FollowScrollController>(undefined);

  useLayoutEffect(() => {
    const element = subtitleListRef.current;
    if (!element) return;

    const wordDrag = createSubtitleWordDrag(element, subtitle, pieces);
    const controller = createFollowScrollController({
      element,
      getActiveIndex: () => subtitleCursor.getActiveSegmentIndex(),
      subscribeActiveIndex: subtitleCursor.subscribeActiveSegmentIndex,
      subscribeSeek: (callback) =>
        engine.seeks.subscribe((seekEvent) => {
          if (
            seekEvent.origin !== 'playbackEnd' &&
            seekEvent.origin !== 'hold' &&
            !wordDrag.isActive()
          ) {
            callback();
          }
        }),
      topLine,
      getLines: () =>
        Array.from(
          element.querySelectorAll<HTMLElement>(
            '[data-subtitle-segment-index]',
          ),
        ),
      isMoving: () => {
        const state = engine.store.get();
        return !wordDrag.isActive() && (isPlaying(state) || isRecording(state));
      },
      isDragging: wordDrag.isActive,
    });
    const unsubscribeTap = subscribeSubtitleWordTap(element, (word) => {
      const frameIndex = getSubtitleSeekFrameIndex(
        getWord(subtitle, word).start,
        engine.store.get(),
      );
      if (frameIndex === undefined || pieces.moveToWord(word)) {
        return;
      }
      const { range } = engine.store.get();
      engine.player.seek(
        Math.max(range?.fromFrame ?? 0, frameIndex),
        'subtitle',
      );
    });
    controller.reset();
    controllerRef.current = controller;

    return () => {
      controllerRef.current = undefined;
      unsubscribeTap();
      wordDrag.dispose();
      controller.dispose();
    };
  }, [subtitle, subtitleCursor, subtitleListRef, pieces, topLine]);

  return useCallback(() => {
    controllerRef.current?.showActive();
  }, []);
};
