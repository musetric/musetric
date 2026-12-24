import { getSungTakeLaterSeconds, getSungTakeMove } from '@musetric/engine';
import { useState } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { moveTake } from './moveTake.js';

export type SungTakeState = 'later' | 'earlier' | 'same' | 'stuck';

type AskedMove = 'moving' | 'stuck';

const getSungTakeState = (
  laterSeconds: number,
  asked: AskedMove | undefined,
): SungTakeState => {
  if (laterSeconds === 0) {
    return 'same';
  }
  if (asked === 'stuck') {
    return asked;
  }
  return laterSeconds > 0 ? 'later' : 'earlier';
};

export type SungTakeFlow = {
  state: SungTakeState;
  moving: boolean;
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
  const [asked, setAsked] = useState<AskedMove>();

  if (
    takeId === undefined ||
    laterSeconds === undefined ||
    toFrames === undefined
  ) {
    return undefined;
  }

  return {
    state: getSungTakeState(laterSeconds, asked),
    moving: asked === 'moving',
    move: () => {
      setAsked('moving');
      void moveTake({ projectId, takeId, laterSeconds, toFrames }).then(
        (moved) => {
          if (moved) {
            onMoved();
          } else {
            setAsked('stuck');
          }
        },
      );
    },
  };
};
