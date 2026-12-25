import { Box } from '@mui/material';
import {
  type FC,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
} from 'react';
import {
  type PieceEdge,
  type PieceModel,
  type PieceSize,
} from './pieceModel.js';
import { subscribePieceEdgeDrag } from './subscribePieceEdgeDrag.js';

const zoneSx = {
  full: { bottom: 0, height: 56 },
  lane: { top: 0, bottom: 0 },
} as const satisfies Record<PieceSize, object>;

const knobSx = {
  full: { bottom: 8, left: 14, width: 16, height: 40, borderRadius: 2 },
  lane: { top: 2, bottom: 2, left: 13, width: 18, borderRadius: 2 },
} as const satisfies Record<PieceSize, object>;

const gripSx = {
  full: { top: 14, left: 6, height: 12 },
  lane: { top: 'calc(50% - 7px)', left: 7, height: 14 },
} as const satisfies Record<PieceSize, object>;

export type PieceColor = 'primary.main' | 'error.main';

export type PieceHandleProps = {
  ref: RefObject<HTMLDivElement | null>;
  areaRef: RefObject<HTMLDivElement | null>;
  edge: PieceEdge;
  model: PieceModel;
  movable: boolean;
  color: PieceColor;
  size: PieceSize;
  drawnBack?: boolean;
  onPressBeside?: () => void;
  onPressInside?: (position: number) => void;
};

export const PieceHandle: FC<PieceHandleProps> = (props) => {
  const { ref, areaRef, edge, model, movable, color, size } = props;
  const { drawnBack = false, onPressBeside, onPressInside } = props;
  const zoneRef = useRef<HTMLDivElement>(null);

  const pressBeside = useEffectEvent(() => onPressBeside?.());
  const pressInside = useEffectEvent((position: number) =>
    onPressInside?.(position),
  );

  useEffect(() => {
    const zone = zoneRef.current;
    const area = areaRef.current;
    if (!movable || !zone || !area) {
      return undefined;
    }
    return subscribePieceEdgeDrag({
      zone,
      area,
      edge,
      model,
      onPressBeside: () => {
        pressBeside();
      },
      onPressInside: (position) => {
        pressInside(position);
      },
    });
  }, [areaRef, edge, model, movable]);

  return (
    <Box
      ref={ref}
      sx={{
        position: 'absolute',
        top: 0,
        bottom: 0,
        left: 0,
        width: 0,
        willChange: 'transform',
        zIndex: 1,
      }}
    >
      <Box
        sx={{
          position: 'absolute',
          top: 0,
          bottom: 0,
          left: -1,
          width: 2,
          bgcolor: color,
        }}
      />
      {movable && (
        <Box
          ref={zoneRef}
          data-control=''
          data-piece-edge={edge}
          sx={{
            ...zoneSx[size],
            position: 'absolute',
            left: -22,
            width: 44,
            pointerEvents: 'auto',
            cursor: 'ew-resize',
          }}
        >
          <Box
            sx={{
              ...knobSx[size],
              position: 'absolute',
              bgcolor: color,
              transition: 'transform 200ms, opacity 200ms',
              ...(drawnBack && { transform: 'scaleX(0.2)', opacity: 0.7 }),
              '&::after': {
                content: '""',
                ...gripSx[size],
                position: 'absolute',
                width: 4,
                border: '1px solid rgba(0, 0, 0, 0.55)',
                borderBlock: 'none',
                boxSizing: 'border-box',
              },
            }}
          />
        </Box>
      )}
    </Box>
  );
};
