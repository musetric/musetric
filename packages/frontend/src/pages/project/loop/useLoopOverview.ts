import { type RefObject, useEffect, useState } from 'react';
import {
  createLoopOverview,
  type LoopOverview,
  type LoopOverviewOptions,
} from './loopOverview.js';

export const useLoopOverview = (
  areaRef: RefObject<HTMLElement | null>,
  options: Omit<LoopOverviewOptions, 'area'>,
): LoopOverview | undefined => {
  const { side, fromSong, moves } = options;
  const [overview, setOverview] = useState<LoopOverview>();

  useEffect(() => {
    const area = areaRef.current;
    if (!area) {
      return undefined;
    }
    const opened = createLoopOverview({ area, side, fromSong, moves });
    setOverview(opened);
    return opened.dispose;
  }, [areaRef, side, fromSong, moves]);

  return overview;
};
