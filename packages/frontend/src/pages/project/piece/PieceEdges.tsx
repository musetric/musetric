import { Box, Typography } from '@mui/material';
import { subscribeResizeObserver } from '@musetric/utils/dom';
import { type FC, useEffect, useRef } from 'react';
import { getPageBackground } from '../pageBackground.js';
import { alignPixel } from '../visualization/visualizationRender.js';
import {
  PieceArrow,
  pieceArrowDrawnHeight,
  pieceArrowWidth,
} from './PieceArrow.js';
import { PieceDark } from './PieceDark.js';
import { type PieceColor, PieceHandle } from './PieceHandle.js';
import {
  type PieceEdge,
  type PieceModel,
  type PieceSize,
  type PieceStep,
} from './pieceModel.js';

const minEndRoom = 32;

const pieceEdges = ['from', 'to'] as const satisfies PieceEdge[];

export type PieceArrowsPlace = {
  left: number;
  lift: number;
  labelsBottom: number;
};

const getCrowdedHeight = (place: PieceArrowsPlace): number =>
  2 * (place.labelsBottom + place.lift + pieceArrowDrawnHeight / 2);

export type PieceEdgesProps = {
  model: PieceModel;
  steps: Record<PieceEdge, PieceStep>;
  movable: boolean;
  color?: PieceColor;
  size?: PieceSize;
  arrows?: PieceArrowsPlace;
  darkDrawn?: boolean;
  drawnBack?: boolean;
  ends?: Record<PieceEdge, string>;
  onPressInside?: (position: number) => void;
};

export const PieceEdges: FC<PieceEdgesProps> = (props) => {
  const { model, steps, movable, color = 'primary.main' } = props;
  const { size = 'full', arrows, darkDrawn = false } = props;
  const { drawnBack, ends, onPressInside } = props;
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

    const render = () => {
      const piece = model.getPiece();
      if (!piece) {
        return;
      }
      const view = model.getView();
      const getX = (position: number) => {
        const ratio = (position - view.from) / (view.to - view.from);
        const x = Math.min(2, Math.max(-1, ratio)) * width;
        return alignPixel(x, window.devicePixelRatio);
      };
      const fromX = getX(piece.from);
      const toX = getX(piece.to);
      before.style.transform = `translateX(${Math.min(0, fromX - width)}px)`;
      after.style.transform = `translateX(${Math.max(0, toX)}px)`;
      from.style.transform = `translateX(${fromX}px)`;
      to.style.transform = `translateX(${toX}px)`;
      area.toggleAttribute('data-tight-from', fromX < minEndRoom);
      area.toggleAttribute('data-tight-to', width - toX < minEndRoom);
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

  const handleProps = {
    areaRef,
    model,
    movable,
    color,
    size,
    drawnBack,
    onPressInside,
  };

  return (
    <Box
      ref={areaRef}
      sx={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        pointerEvents: 'none',
        '&[data-tight-from] > [data-end="from"]': { visibility: 'hidden' },
        '&[data-tight-to] > [data-end="to"]': { visibility: 'hidden' },
      }}
    >
      <PieceDark ref={beforeRef} drawn={darkDrawn} onStep={steps.from.onStep} />
      <PieceDark ref={afterRef} drawn={darkDrawn} onStep={steps.to.onStep} />
      {ends &&
        pieceEdges.map((edge) => (
          <Typography
            key={edge}
            component='span'
            data-end={edge}
            sx={{
              position: 'absolute',
              top: 0,
              bottom: 0,
              [edge === 'from' ? 'left' : 'right']: 0,
              display: 'flex',
              alignItems: 'center',
              px: 0.5,
              bgcolor: getPageBackground,
              fontSize: 11.5,
              fontWeight: 500,
              lineHeight: 1,
              color: 'rgba(255, 255, 255, 0.85)',
              fontVariantNumeric: 'tabular-nums',
              pointerEvents: 'none',
            }}
          >
            {ends[edge]}
          </Typography>
        ))}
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
      {arrows && (
        <Box
          sx={{
            position: 'absolute',
            inset: 0,
            zIndex: 1,
            containerType: 'size',
          }}
        >
          {pieceEdges.map((edge) => (
            <PieceArrow
              key={edge}
              edge={edge}
              step={steps[edge]}
              sx={{
                position: 'absolute',
                top: `calc(50% - ${arrows.lift + pieceArrowWidth / 2}px)`,
                ...(edge === 'from' ? { left: arrows.left } : { right: 0 }),
                [`@container (max-height: ${getCrowdedHeight(arrows)}px)`]: {
                  display: 'none',
                },
              }}
            />
          ))}
        </Box>
      )}
    </Box>
  );
};
