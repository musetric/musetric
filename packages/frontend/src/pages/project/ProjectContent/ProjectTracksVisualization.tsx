import { alpha, Box, Typography } from '@mui/material';
import { isTryWriting } from '@musetric/engine';
import { keepNearbyTouches } from '@musetric/interaction';
import { type FC, useEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { LoopEdges } from '../loop/LoopEdges.js';
import { useLoopOverview } from '../loop/useLoopOverview.js';
import { getTrackKey, tracks } from '../mix/trackVolume.js';
import { TrackVolumeCell } from '../mix/TrackVolumeCell.js';
import { pieceArrowWidth } from '../piece/PieceArrow.js';
import { useSeekDrag } from '../player/useSeekDrag.js';
import { keepSystemGesturesOut } from '../systemGestures.js';
import { WaveformCanvas } from '../waveform/WaveformCanvas.js';
import { playedWidthVariable, useTracksWindow } from './useTracksWindow.js';

const volumeColumnWidth = 150;
const arrowsPlace = { left: 0, lift: 0, labelsBottom: 0 };

const rowsSx = {
  display: 'grid',
  gridTemplateRows: `repeat(${tracks.length}, minmax(0, 1fr))`,
  rowGap: 1,
  minWidth: 0,
  minHeight: 0,
} as const;

const seekInside = (position: number) => {
  engine.player.seek(Math.round(position), 'tracksVisualization');
};

export const ProjectTracksVisualization: FC = () => {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const cursorRef = useRef<HTMLDivElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const singing = useEngineClock((clock, state) => isTryWriting(state, clock));
  const overview = useLoopOverview(lanesRef, { side: pieceArrowWidth });
  useSeekDrag({
    elementRef: lanesRef,
    origin: 'tracksVisualization',
    disabled: !overview || singing,
    model: overview,
  });
  useTracksWindow({ lanesRef, cursorRef, timeRef, overview });
  useEffect(() => keepNearbyTouches(lanesRef.current), []);
  useEffect(() => {
    const surface = surfaceRef.current;
    return surface ? keepSystemGesturesOut(surface) : undefined;
  }, []);

  return (
    <Box
      ref={surfaceRef}
      sx={{
        display: 'grid',
        gridTemplateColumns: `minmax(0, 1fr) ${volumeColumnWidth}px`,
        columnGap: 1,
        height: '100%',
        overflow: 'hidden',
      }}
    >
      <Box ref={lanesRef} sx={{ ...rowsSx, position: 'relative' }}>
        {tracks.map((track) => (
          <Box
            key={getTrackKey(track)}
            sx={{
              position: 'relative',
              isolation: 'isolate',
              overflow: 'hidden',
              borderRadius: 1.5,
              bgcolor: 'background.default',
              minHeight: 0,
              cursor: 'ew-resize',
            }}
          >
            <WaveformCanvas {...track} />
            <Box
              sx={(theme) => ({
                position: 'absolute',
                inset: 0,
                transform: `translateX(var(${playedWidthVariable}, 0px))`,
                bgcolor: alpha(theme.palette.background.default, 0.6),
                pointerEvents: 'none',
                willChange: 'transform',
              })}
            />
          </Box>
        ))}
        <Box
          ref={cursorRef}
          sx={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: '1px',
            bgcolor: 'primary.main',
            pointerEvents: 'none',
            willChange: 'transform',
          }}
        />
        {overview && (
          <LoopEdges
            model={overview}
            arrows={arrowsPlace}
            onPressInside={seekInside}
          />
        )}
        <Typography
          ref={timeRef}
          variant='caption'
          sx={{
            position: 'absolute',
            top: 2,
            left: 0,
            px: 1,
            borderRadius: 1,
            bgcolor: 'common.black',
            color: 'primary.main',
            lineHeight: 1.2,
            zIndex: 1,
            pointerEvents: 'none',
            willChange: 'transform',
          }}
        />
      </Box>
      <Box sx={rowsSx}>
        {tracks.map((track) => (
          <TrackVolumeCell key={getTrackKey(track)} target={track} />
        ))}
      </Box>
    </Box>
  );
};
