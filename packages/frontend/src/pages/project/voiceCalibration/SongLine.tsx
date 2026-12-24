import { Box } from '@mui/material';
import { type FC, type PointerEvent, useRef } from 'react';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export type SongLineProps = {
  onGoTo: (share: number) => void;
};

export const SongLine: FC<SongLineProps> = (props) => {
  const { onGoTo } = props;
  const ref = useRef<HTMLDivElement>(null);
  const range = useEngineStore((state) => state.range);
  const frameCount = useEngineStore((state) => state.frameCount ?? 0);

  const go = (event: PointerEvent) => {
    const box = ref.current?.getBoundingClientRect();
    if (box && box.width > 0) {
      const share = (event.clientX - box.left) / box.width;
      onGoTo(Math.min(1, Math.max(0, share)));
    }
  };
  const toPercent = (frame: number) => `${(frame / frameCount) * 100}%`;

  return (
    <Box
      ref={ref}
      aria-hidden
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        go(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          go(event);
        }
      }}
      sx={{
        position: 'relative',
        flex: 'none',
        height: 16,
        cursor: 'pointer',
        touchAction: 'none',
        '&::before': {
          content: '""',
          position: 'absolute',
          top: 7,
          left: 0,
          right: 0,
          height: 2,
          borderRadius: 0.25,
          bgcolor: 'action.disabled',
        },
      }}
    >
      {range && frameCount > 0 && (
        <Box
          sx={{
            position: 'absolute',
            top: 5,
            height: 6,
            minWidth: 8,
            borderRadius: 0.75,
            bgcolor: 'primary.main',
          }}
          style={{
            left: toPercent(range.fromFrame),
            width: toPercent(range.toFrame - range.fromFrame),
          }}
        />
      )}
    </Box>
  );
};
