import { useQuery } from '@tanstack/react-query';
import { type RefObject, useEffect, useState } from 'react';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import {
  createLoopOverview,
  type LoopOverview,
  type LoopOverviewOptions,
} from './loopOverview.js';

export const useLoopOverview = (
  areaRef: RefObject<HTMLElement | null>,
  options: Omit<LoopOverviewOptions, 'area'>,
): LoopOverview | undefined => {
  const { side, fromSong } = options;
  const { projectId } = routes.project.useAssertMatch();
  const subtitle = useQuery(endpoints.subtitle.get(projectId)).data;
  const [overview, setOverview] = useState<LoopOverview>();

  useEffect(() => {
    const area = areaRef.current;
    if (!area) {
      return undefined;
    }
    const opened = createLoopOverview({ area, side, fromSong });
    setOverview(opened);
    return opened.dispose;
  }, [areaRef, side, fromSong]);

  useEffect(() => {
    overview?.setSubtitle(subtitle ?? []);
  }, [overview, subtitle]);

  return overview;
};
