import { type EngineSeekOrigin } from '@musetric/engine';
import { createPointerDrag } from '@musetric/interaction';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type RefObject, useEffect } from 'react';
import { engine } from '../../../engine/engine.js';
import { subscribeForeignSeek } from '../../../engine/foreignSeek.js';
import { createInteractionFreeze } from '../../../engine/interactionFreeze.js';
import { playHaptic } from '../haptics.js';
import { type PieceModel, type PieceSpan } from '../piece/pieceModel.js';

const touchLockDistance = 8;

type SeekPlace = {
  view: PieceSpan;
  piece: PieceSpan | undefined;
  limits: PieceSpan;
};

const getSeekPlace = (
  model: Pick<PieceModel, 'getPiece' | 'getView'> | undefined,
): SeekPlace | undefined => {
  const { frameCount } = engine.store.get();
  if (!frameCount) {
    return undefined;
  }
  const song = { from: 0, to: frameCount };
  const piece = model?.getPiece();
  return { view: model?.getView() ?? song, piece, limits: piece ?? song };
};

export type SeekDragOptions = {
  elementRef: RefObject<HTMLElement | null>;
  origin: EngineSeekOrigin;
  disabled?: boolean;
  model?: Pick<PieceModel, 'getPiece' | 'getView'>;
};

export const useSeekDrag = (options: SeekDragOptions) => {
  const { elementRef, origin, disabled = false, model } = options;

  useEffect(() => {
    const element = elementRef.current;
    if (!element || disabled) return;

    const freeze = createInteractionFreeze();
    const drag = createPointerDrag(element, (press) => {
      const place = getSeekPlace(model);
      if (!place) return undefined;
      const { limits, piece, view } = place;
      const relative = press.pointerType === 'touch';
      let { left, width } = element.getBoundingClientRect();
      const getFrames = (pixels: number) =>
        (pixels / width) * (view.to - view.from);
      const getFrameAt = (clientX: number) =>
        view.from + getFrames(clientX - left);
      const pressedFrame = getFrameAt(press.clientX);
      if (piece && (pressedFrame < limits.from || pressedFrame > limits.to)) {
        return undefined;
      }

      freeze.freeze();
      const startFrame = engine.position.read();
      let lockX: number | undefined = undefined;
      let pinned = false;
      const unsubscribeResize = subscribeResizeObserver(element, () => {
        ({ left, width } = element.getBoundingClientRect());
      });

      const seek = (frameIndex: number) => {
        const clamped = Math.min(
          Math.max(Math.round(frameIndex), limits.from),
          limits.to,
        );
        const atEdge = clamped <= limits.from || clamped >= limits.to;
        if (atEdge && !pinned) {
          playHaptic('detent');
        }
        pinned = atEdge;
        engine.player.seek(clamped, origin);
      };

      if (!relative) {
        seek(pressedFrame);
      }
      return {
        move: (event) => {
          if (!relative) {
            seek(getFrameAt(event.clientX));
            return;
          }
          if (
            lockX === undefined &&
            Math.abs(event.clientX - press.clientX) < touchLockDistance
          ) {
            return;
          }
          lockX ??= event.clientX;
          seek(startFrame + getFrames(event.clientX - lockX));
        },
        end: () => {
          unsubscribeResize();
          if (piece && relative && lockX === undefined) {
            seek(pressedFrame);
          }
          freeze.release();
        },
        cancel: () => {
          unsubscribeResize();
          engine.player.seek(startFrame, origin);
          freeze.release();
        },
      };
    });

    const unsubscribeSeek = subscribeForeignSeek(origin, drag.stop);

    return () => {
      unsubscribeSeek();
      drag.dispose();
    };
  }, [elementRef, origin, disabled, model]);
};
