import { createPointerDrag } from '@musetric/interaction';
import { playHaptic } from '../haptics.js';
import { createPieceEdgePush } from './pieceEdgePush.js';
import {
  type PieceEdge,
  type PieceModel,
  type PieceSpan,
} from './pieceModel.js';

const dragSlop = 3;
const knobHalfWidth = 9;

export type PieceEdgeDragOptions = {
  zone: HTMLElement;
  area: HTMLElement;
  edge: PieceEdge;
  model: PieceModel;
  onPressBeside?: () => void;
  onPressInside?: (position: number) => void;
};

export const subscribePieceEdgeDrag = (
  options: PieceEdgeDragOptions,
): (() => void) => {
  const { zone, area, edge, model, onPressBeside, onPressInside } = options;

  const getPositionAt = (clientX: number): number => {
    const { left, width } = area.getBoundingClientRect();
    const view = model.getView();
    const ratio = Math.min(1, Math.max(0, (clientX - left) / width));
    return view.from + ratio * (view.to - view.from);
  };

  const getEdgeX = (piece: PieceSpan): number => {
    const view = model.getView();
    const { left, width } = area.getBoundingClientRect();
    return left + ((piece[edge] - view.from) / (view.to - view.from)) * width;
  };

  const drag = createPointerDrag(zone, (press) => {
    press.stopPropagation();
    const piece = model.getPiece();
    if (!piece) {
      return undefined;
    }
    const edgeX = getEdgeX(piece);
    model.holdEdge();
    const offset = edgeX - press.clientX;
    let clientX = edgeX;
    let moved = false;
    let limited = false;

    const moveEdge = () => {
      const result = model.moveEdge(edge, getPositionAt(clientX));
      if (result.limited && !limited) {
        playHaptic('detent');
      }
      ({ limited } = result);
    };
    const push = createPieceEdgePush(area, (side, share, strength) => {
      if (!limited) {
        model.pushView(side, share, strength);
      }
      moveEdge();
    });
    const drop = () => {
      push.stop();
      if (moved) {
        model.dropEdge(edge);
      } else {
        model.leaveEdge();
      }
    };

    return {
      move: (event) => {
        if (!moved && Math.abs(event.clientX - press.clientX) <= dragSlop) {
          return;
        }
        if (!moved) {
          moved = true;
          playHaptic('grab');
        }
        clientX = event.clientX + offset;
        push.move(clientX);
        moveEdge();
      },
      end: () => {
        drop();
        if (moved) {
          return;
        }
        const beside = edge === 'from' ? offset : -offset;
        if (beside > knobHalfWidth) {
          onPressBeside?.();
        } else if (beside < -knobHalfWidth) {
          onPressInside?.(getPositionAt(press.clientX));
        }
      },
      cancel: drop,
    };
  });
  return drag.dispose;
};
