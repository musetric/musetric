import { Box, Stack } from '@mui/material';
import { isPlaying, isTryRunning } from '@musetric/engine';
import { keepNearbyTouches } from '@musetric/interaction';
import { useQuery } from '@tanstack/react-query';
import { type FC, useEffect, useRef, useState } from 'react';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { PieceArrow, pieceArrowWidth } from '../piece/PieceArrow.js';
import { type PieceEdge } from '../piece/pieceModel.js';
import { loopBarAnchor } from '../useNoticePlace.js';
import { LoopEdgeBubble } from './LoopEdgeBubble.js';
import { LoopLane } from './LoopLane.js';
import { LoopSecondsLeft } from './LoopSecondsLeft.js';
import { LoopSongLine } from './LoopSongLine.js';
import { useHeldEdge } from './useHeldEdge.js';
import { useLoopOverview } from './useLoopOverview.js';
import { useLoopSteps } from './useLoopSteps.js';

const laneSide = 40;
const handlesStayMilliseconds = 3000;

const useHandlesDrawnBack = (held: PieceEdge | undefined) => {
  const playing = useEngineStore(isPlaying);
  const [touches, setTouches] = useState(1);

  useEffect(() => {
    if (touches === 0 || held) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setTouches(0);
    }, handlesStayMilliseconds);
    return () => {
      clearTimeout(timer);
    };
  }, [touches, held]);

  return {
    drawnBack: playing && touches === 0 && !held,
    touch: () => {
      setTouches((count) => count + 1);
    },
  };
};

export const LoopBar: FC = () => {
  const { projectId } = routes.project.useAssertMatch();
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const laneRef = useRef<HTMLDivElement>(null);
  const overview = useLoopOverview(laneRef, { side: laneSide, fromSong: true });
  const steps = useLoopSteps();
  const trying = useEngineStore(isTryRunning);
  const held = useHeldEdge(overview);
  const { drawnBack, touch } = useHandlesDrawnBack(held);

  return (
    <Stack
      ref={keepNearbyTouches}
      direction='row'
      sx={{
        alignItems: 'flex-end',
        flexGrow: 1,
        minWidth: 0,
        anchorName: loopBarAnchor,
      }}
    >
      <PieceArrow edge='from' step={steps.from} />
      <Box
        onPointerDownCapture={touch}
        sx={{ flexGrow: 1, minWidth: 0, position: 'relative' }}
      >
        {overview && held && (
          <LoopEdgeBubble
            overview={overview}
            edge={held}
            subtitle={subtitle ?? []}
          />
        )}
        <LoopSongLine overview={overview} />
        <LoopLane
          ref={laneRef}
          overview={overview}
          handlesDrawnBack={drawnBack}
        />
      </Box>
      {trying ? (
        <Stack
          sx={{
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            width: pieceArrowWidth,
            height: pieceArrowWidth,
          }}
        >
          <LoopSecondsLeft />
        </Stack>
      ) : (
        <PieceArrow edge='to' step={steps.to} />
      )}
    </Stack>
  );
};
