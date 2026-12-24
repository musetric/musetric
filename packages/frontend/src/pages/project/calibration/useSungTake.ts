import { getSungTakeLaterSeconds, getSungTakeMove } from '@musetric/engine';
import { useState } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

export type SungTakeState = 'later' | 'earlier' | 'same' | 'stuck';

const getSungTakeState = (
  laterSeconds: number,
  failed: boolean,
): SungTakeState => {
  if (laterSeconds === 0) {
    return 'same';
  }
  if (failed) {
    return 'stuck';
  }
  return laterSeconds > 0 ? 'later' : 'earlier';
};

export type SungTakeFlow = {
  state: SungTakeState;
  move: () => void;
};

export const useSungTake = (
  projectId: number,
  onMoved: () => void,
): SungTakeFlow | undefined => {
  const { sampleRate } = engine.opened;
  const takeId = useEngineStore((state) => state.sungTake?.takeId);
  const laterSeconds = useEngineStore((state) =>
    getSungTakeLaterSeconds(state, sampleRate),
  );
  const toFrames = useEngineStore(getSungTakeMove);
  const setMovedTake = useProjectStore((state) => state.setMovedTake);
  const [failed, setFailed] = useState(false);

  if (
    takeId === undefined ||
    laterSeconds === undefined ||
    toFrames === undefined
  ) {
    return undefined;
  }

  const moveTake = async () => {
    setFailed(false);
    const outcome = await engine.project.changeTake(projectId, takeId, {
      movedFrames: toFrames,
    });
    if (outcome.status !== 'changed') {
      setFailed(true);
      return;
    }
    const { movedFrames = 0 } = outcome.before;
    setMovedTake({ projectId, takeId, laterSeconds, movedFrames });
    onMoved();
  };

  return {
    state: getSungTakeState(laterSeconds, failed),
    move: () => {
      void moveTake();
    },
  };
};
