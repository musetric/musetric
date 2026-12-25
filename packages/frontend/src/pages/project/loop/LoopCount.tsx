import { Box } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC, useEffect, useRef } from 'react';
import { engine } from '../../../engine/engine.js';
import { CountPlate } from '../count/CountPlate.js';
import { followSeconds } from '../count/followSeconds.js';
import { getLastBeatShare, type RunUp } from '../count/runUp.js';
import { useProjectStore } from '../store.js';
import { useLoopRunUp, useLoopWordsOutOfSight } from './useLoopCount.js';

const appear = keyframes`
  from { opacity: 0; }
`;

const plateSx = {
  display: 'flex',
  justifyContent: 'center',
  alignItems: 'center',
} as const;

export type LoopCountOnPictureProps = {
  runUp: RunUp | undefined;
  words?: string;
};

export const LoopCountOnPicture: FC<LoopCountOnPictureProps> = (props) => {
  const { runUp, words } = props;
  const dimRef = useRef<HTMLDivElement>(null);

  useEffect(
    () =>
      runUp &&
      followSeconds((seconds) => {
        dimRef.current?.style.setProperty(
          'opacity',
          `${1 - getLastBeatShare(runUp, seconds)}`,
        );
      }),
    [runUp],
  );

  if (!runUp) {
    return undefined;
  }

  return (
    <Box
      data-control=''
      onPointerDown={() => {
        void engine.player.takeBackTry();
      }}
      sx={{
        ...plateSx,
        position: 'absolute',
        inset: 0,
        zIndex: 2,
        animation: `${appear} 200ms ease-out`,
        touchAction: 'none',
      }}
    >
      <Box
        ref={dimRef}
        sx={{
          position: 'absolute',
          inset: 0,
          zIndex: -1,
          backgroundColor: 'rgba(0, 0, 0, 0.6)',
          willChange: 'opacity',
        }}
      />
      <CountPlate runUp={runUp} words={words} />
    </Box>
  );
};

export const LoopCountOverMicrophone: FC = () => {
  const runUp = useLoopRunUp();
  const words = useLoopWordsOutOfSight();
  const pictureOpen = useProjectStore((state) => state.spectrogramOpen);

  if (!runUp || pictureOpen) {
    return undefined;
  }

  return (
    <Box
      sx={{
        ...plateSx,
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: '100%',
        mb: 2,
        zIndex: 2,
        pointerEvents: 'none',
      }}
    >
      <CountPlate runUp={runUp} words={words} />
    </Box>
  );
};
