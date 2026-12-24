import { Box } from '@mui/material';
import {
  type FC,
  type RefObject,
  useEffect,
  useEffectEvent,
  useRef,
} from 'react';
import { type PieceEdge, type PieceModel } from './pieceModel.js';
import { subscribePieceEdgeDrag } from './subscribePieceEdgeDrag.js';

export type PieceColor = 'primary.main' | 'error.main';

export type PieceHandleProps = {
  ref: RefObject<HTMLDivElement | null>;
  areaRef: RefObject<HTMLDivElement | null>;
  edge: PieceEdge;
  model: PieceModel;
  movable: boolean;
  color: PieceColor;
  onPressBeside?: () => void;
};

export const PieceHandle: FC<PieceHandleProps> = (props) => {
  const { ref, areaRef, edge, model, movable, color, onPressBeside } = props;
  const zoneRef = useRef<HTMLDivElement>(null);

  const pressBeside = useEffectEvent(() => onPressBeside?.());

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
            position: 'absolute',
            bottom: 0,
            left: -22,
            width: 44,
            height: 56,
            pointerEvents: 'auto',
            cursor: 'ew-resize',
          }}
        >
          <Box
            sx={{
              position: 'absolute',
              bottom: 8,
              left: 14,
              width: 16,
              height: 40,
              borderRadius: 2,
              bgcolor: color,
              '&::after': {
                content: '""',
                position: 'absolute',
                top: 14,
                left: 6,
                width: 4,
                height: 12,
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
