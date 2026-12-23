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

export type PieceColor = 'primary.main' | 'error.main';

const zoneSx = {
  full: { bottom: 0, height: 56 },
  lane: { top: 0, bottom: 0 },
} as const satisfies Record<PieceSize, object>;

const knobSx = {
  full: { bottom: 8, left: 14, width: 16, height: 40, borderRadius: 2 },
  lane: { top: 3, bottom: 3, left: 17, width: 10, borderRadius: 1 },
} as const satisfies Record<PieceSize, object>;

const gripSx = {
  full: { top: 14, left: 6, height: 12 },
  lane: { top: 6, left: 3, height: 8 },
} as const satisfies Record<PieceSize, object>;

export type PieceHandleProps = {
  ref: RefObject<HTMLDivElement | null>;
  areaRef: RefObject<HTMLDivElement | null>;
  edge: PieceEdge;
  model: PieceModel;
  movable: boolean;
  color: PieceColor;
  size: PieceSize;
  onPressBeside?: () => void;
  onPressInside?: (position: number) => void;
};

export const PieceHandle: FC<PieceHandleProps> = (props) => {
  const { ref, areaRef, edge, model, movable, color, size } = props;
  const { onPressBeside, onPressInside } = props;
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
