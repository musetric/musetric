import { Box } from '@mui/material';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, useEffect, useRef } from 'react';
import { PieceDark } from './PieceDark.js';
import { type PieceColor, PieceHandle } from './PieceHandle.js';
import {
  type PieceEdge,
  type PieceModel,
  type PieceSize,
  type PieceStep,
} from './pieceModel.js';

const minArrowRoom = 30;
const minEndRoom = 84;

export type PieceEdgesProps = {
  model: PieceModel;
  steps: Record<PieceEdge, PieceStep>;
  movable: boolean;
  color?: PieceColor;
  size?: PieceSize;
  arrowLift?: number;
  arrowsHidden?: boolean;
  ends?: Record<PieceEdge, string>;
  onPressInside?: (position: number) => void;
};

export const PieceEdges: FC<PieceEdgesProps> = (props) => {
  const { model, steps, movable, color = 'primary.main' } = props;
  const { size = 'full', arrowLift, arrowsHidden } = props;
  const { ends, onPressInside } = props;
  const areaRef = useRef<HTMLDivElement>(null);
  const beforeRef = useRef<HTMLDivElement>(null);
  const afterRef = useRef<HTMLDivElement>(null);
  const fromRef = useRef<HTMLDivElement>(null);
  const toRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const area = areaRef.current;
    const before = beforeRef.current;
    const after = afterRef.current;
    const from = fromRef.current;
    const to = toRef.current;
    if (!area || !before || !after || !from || !to) {
      return;
    }
    let { width } = area.getBoundingClientRect();

    const getX = (position: number) => {
      const view = model.getView();
      return ((position - view.from) / (view.to - view.from)) * width;
    };
    const placeDark = (dark: HTMLElement, room: number) => {
      const shown = Math.min(width, Math.max(0, room));
      dark.style.width = `${shown}px`;
      dark.toggleAttribute('data-narrow', shown < minArrowRoom);
      dark.toggleAttribute('data-tight', shown < minEndRoom);
    };
    const render = () => {
      const piece = model.getPiece();
      if (!piece) {
        return;
      }
      const fromX = getX(piece.from);
      const toX = getX(piece.to);
      placeDark(before, fromX);
      placeDark(after, width - toX);
      from.style.transform = `translateX(${fromX}px)`;
      to.style.transform = `translateX(${toX}px)`;
    };

    render();
    const unsubscribeModel = model.subscribe(render);
    const unsubscribeResize = subscribeResizeObserver(area, () => {
      ({ width } = area.getBoundingClientRect());
      render();
    });
    return () => {
      unsubscribeModel();
      unsubscribeResize();
    };
  }, [model]);

  const darkProps = { size, arrowLift, arrowsHidden };
  const handleProps = { areaRef, model, movable, color, size, onPressInside };

  return (
    <Box
      ref={areaRef}
      sx={{
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
      }}
    >
      <PieceDark
        ref={beforeRef}
        edge='from'
        step={steps.from}
        end={ends?.from}
        {...darkProps}
      />
      <PieceDark
        ref={afterRef}
        edge='to'
        step={steps.to}
        end={ends?.to}
        {...darkProps}
      />
      <PieceHandle
        ref={fromRef}
        edge='from'
        onPressBeside={steps.from.onStep}
        {...handleProps}
      />
      <PieceHandle
        ref={toRef}
        edge='to'
        onPressBeside={steps.to.onStep}
        {...handleProps}
      />
    </Box>
  );
};
