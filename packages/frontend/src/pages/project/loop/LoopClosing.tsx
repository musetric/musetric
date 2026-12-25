import { Box } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type EngineRange } from '@musetric/engine';
import { type FC, useEffect, useState } from 'react';
import { engine } from '../../../engine/engine.js';
import { getSongFrames } from '../../../engine/enginePosition.js';

const toPercent = (share: number) => `${share * 100}%`;

const createShrink = (left: string, width: string) => keyframes`
  from { left: 0; width: 100%; opacity: 0.6; }
  70% { left: ${left}; width: ${width}; opacity: 0.6; }
  to { left: ${left}; width: ${width}; opacity: 0; }
`;

export type LoopClosingProps = {
  range: EngineRange;
  onEnd: () => void;
};

export const LoopClosing: FC<LoopClosingProps> = (props) => {
  const { range, onEnd } = props;
  const songFrames = getSongFrames(engine.store.get());
  const left = toPercent(range.fromFrame / songFrames);
  const width = toPercent((range.toFrame - range.fromFrame) / songFrames);

  return (
    <Box
      onAnimationEnd={onEnd}
      sx={{
        position: 'absolute',
        top: 'calc(50% - 7px)',
        left,
        width,
        height: 14,
        borderRadius: 1,
        bgcolor: 'primary.main',
        opacity: 0,
        pointerEvents: 'none',
        animation: `${createShrink(left, width)} 520ms cubic-bezier(0.22, 0.9, 0.3, 1)`,
      }}
    />
  );
};

export const useClosedLoop = () => {
  const [closed, setClosed] = useState<EngineRange>();

  useEffect(() => {
    let { range: last } = engine.store.get();
    return engine.store.subscribe(
      (state) => state.range,
      (range) => {
        setClosed(range ? undefined : last);
        last = range;
      },
    );
  }, []);

  return {
    closed,
    forget: () => {
      setClosed(undefined);
    },
  };
};
