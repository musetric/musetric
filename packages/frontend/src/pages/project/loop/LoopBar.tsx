import { Box, Stack } from '@mui/material';
import { keepNearbyTouches } from '@musetric/interaction';
import { type FC, useRef } from 'react';
import { PieceArrow } from '../piece/PieceArrow.js';
import { LoopLane } from './LoopLane.js';
import { LoopSongLine } from './LoopSongLine.js';
import { useLoopOverview } from './useLoopOverview.js';
import { useLoopSteps } from './useLoopSteps.js';

const laneSide = 36;
const arrowHeight = 40;

export const LoopBar: FC = () => {
  const laneRef = useRef<HTMLDivElement>(null);
  const overview = useLoopOverview(laneRef, { side: laneSide, fromSong: true });
  const steps = useLoopSteps();

  return (
    <Stack
      ref={keepNearbyTouches}
      direction='row'
      sx={{ flex: '1 1 0', minWidth: 0 }}
    >
      <PieceArrow edge='from' step={steps.from} height={arrowHeight} />
      <Box sx={{ flexGrow: 1, minWidth: 0 }}>
        <LoopSongLine overview={overview} />
        <LoopLane ref={laneRef} overview={overview} />
      </Box>
      <PieceArrow edge='to' step={steps.to} height={arrowHeight} />
    </Stack>
  );
};
