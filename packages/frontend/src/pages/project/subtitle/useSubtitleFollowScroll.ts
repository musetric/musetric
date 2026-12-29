import { useTheme } from '@mui/material/styles';
import { type api } from '@musetric/api';
import { isPlaying, isRecording } from '@musetric/engine';
import {
  createFollowScrollController,
  type FollowScrollController,
} from '@musetric/interaction';
import { type RefObject, useCallback, useLayoutEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { getWord } from '../loop/loopRange.js';
import { type SubtitleCursor } from './subtitleCursor.js';
import { type SubtitlePieces } from './subtitlePieces.js';
import { getSubtitleSeekFrameIndex } from './subtitleSeek.js';
import { playSubtitleWave } from './subtitleWave.js';
import { createSubtitleWordDrag } from './subtitleWordDrag.js';
import { subscribeSubtitleTap } from './subtitleWordTap.js';

export type SubtitleFollowScrollOptions = {
  subtitle: api.subtitle.Segment[];
  subtitleCursor: SubtitleCursor;
  listRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  pieces: SubtitlePieces;
};

export const useSubtitleFollowScroll = (
  options: SubtitleFollowScrollOptions,
) => {
  const { subtitle, subtitleCursor, listRef, contentRef, pieces } = options;
  const waveColor = useTheme().palette.primary.main;
  const controllerRef = useRef<FollowScrollController>(undefined);

  useLayoutEffect(() => {
    const element = listRef.current;
    const content = contentRef.current;
    if (!element || !content) return;

    const wordDrag = createSubtitleWordDrag(element, subtitle, pieces);
    const controller = createFollowScrollController({
      element,
      content,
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
      getLines: () =>
        Array.from(
          content.querySelectorAll<HTMLElement>(
            '[data-subtitle-segment-index]',
          ),
        ),
      isMoving: () => {
        const state = engine.store.get();
        return !wordDrag.isActive() && (isPlaying(state) || isRecording(state));
      },
      isDragging: wordDrag.isActive,
    });
    const unsubscribeTap = subscribeSubtitleTap(element, (tap) => {
      const { word } = tap;
      const frameIndex = getSubtitleSeekFrameIndex(
        getWord(subtitle, word).start,
        engine.store.get(),
      );
      if (frameIndex === undefined) {
        return;
      }
      const move = pieces.moveToWord(word, frameIndex);
      if (move === 'refused') {
        return;
      }
      if (move === 'seek') {
        const { range } = engine.store.get();
        engine.player.seek(
          Math.max(range?.fromFrame ?? 0, frameIndex),
          'subtitle',
        );
        controller.showLine(word.segmentIndex);
      }
      playSubtitleWave(content, tap, waveColor);
    });
    controller.reset();
    controllerRef.current = controller;

    return () => {
      controllerRef.current = undefined;
      unsubscribeTap();
      wordDrag.dispose();
      controller.dispose();
    };
  }, [subtitle, subtitleCursor, listRef, contentRef, pieces, waveColor]);

  return useCallback(() => {
    controllerRef.current?.showActive();
  }, []);
};
