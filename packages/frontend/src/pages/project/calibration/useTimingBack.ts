import { useEffect, useEffectEvent } from 'react';
import { engine } from '../../../engine/engine.js';

export const useTimingBack = (
  waiting: boolean,
  onChanged: (back: boolean) => void,
): void => {
  const tell = useEffectEvent(onChanged);
  useEffect(() => {
    if (!waiting) {
      return undefined;
    }
    const unsubscribe = engine.store.subscribe(
      (state) => state.latencySource,
      (source) => {
        tell(source !== 'estimated');
      },
    );
    const stopWatching = engine.calibration.watchDelay();
    return () => {
      stopWatching();
      unsubscribe();
    };
  }, [waiting]);
};
