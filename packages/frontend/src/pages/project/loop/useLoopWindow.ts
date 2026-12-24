import { isLoopFixed } from '@musetric/engine';
import { type RefObject, useEffect } from 'react';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { loopView } from './loopView.js';

export const useLoopWindow = (areaRef: RefObject<HTMLElement | null>) => {
  const looping = useEngineStore((state) => state.range !== undefined);
  const fixed = useEngineStore(isLoopFixed);

  useEffect(() => {
    const area = areaRef.current;
    const { range } = engine.store.get();
    if (!area || !looping || !range) {
      return;
    }
    if (fixed) {
      loopView.fill(range, area.clientWidth);
    } else if (!loopView.isRunning()) {
      loopView.follow(range);
    }
  }, [areaRef, looping, fixed]);
};
