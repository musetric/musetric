import { isLoopFixed, isTryWriting } from '@musetric/engine';
import { type FC } from 'react';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { PieceEdges, type PieceEdgesProps } from '../piece/PieceEdges.js';
import { useLoopSteps } from './useLoopSteps.js';

export type LoopEdgesProps = Omit<
  PieceEdgesProps,
  'steps' | 'movable' | 'color'
>;

export const LoopEdges: FC<LoopEdgesProps> = (props) => {
  const looping = useEngineStore((state) => state.range !== undefined);
  const fixed = useEngineStore(isLoopFixed);
  const singing = useEngineClock((clock, state) => isTryWriting(state, clock));
  const steps = useLoopSteps();

  return looping ? (
    <PieceEdges
      {...props}
      steps={steps}
      movable={!fixed}
      color={singing ? 'error.main' : 'primary.main'}
    />
  ) : undefined;
};
