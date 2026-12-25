import { isCountingIn } from '@musetric/engine';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type RunUp } from '../count/runUp.js';
import { useProjectStore } from '../store.js';
import { getFirstLineOfLoop, getLoopRunUp } from './loopTryPlan.js';

export const useLoopRunUp = (): RunUp | undefined => {
  const range = useEngineStore((state) => state.range);
  const metronomeBeats = useEngineStore((state) => state.metronomeBeats);
  const tempoRatio = useEngineStore((state) => state.tempoRatio);
  const counting = useEngineClock((clock, state) => isCountingIn(state, clock));
  const { sampleRate } = engine.opened;

  return useMemo(
    () =>
      counting
        ? getLoopRunUp({ range, metronomeBeats, tempoRatio, sampleRate })
        : undefined,
    [counting, range, metronomeBeats, tempoRatio, sampleRate],
  );
};

export const useLoopWordsOutOfSight = (): string => {
  const { projectId } = routes.project.useAssertMatch();
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const subtitle = subtitleQuery.data;
  const range = useEngineStore((state) => state.range);
  const lyricsOpen = useProjectStore((state) => state.detailsView === 'text');
  const { sampleRate } = engine.opened;

  return useMemo(
    () =>
      subtitle && !lyricsOpen
        ? getFirstLineOfLoop({ subtitle, range, sampleRate })
        : '',
    [subtitle, range, lyricsOpen, sampleRate],
  );
};
