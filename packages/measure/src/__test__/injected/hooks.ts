import {
  type Engine,
  type EngineMeasure,
  type EngineMeasured,
  type EngineMeasurePoints,
} from '@musetric/engine';
import { type WorkerWatch } from './workerWatch.js';

export type PageHooks = EngineMeasurePoints & {
  engine: Engine;
  measure: (command: EngineMeasure) => Promise<EngineMeasured>;
  workers: WorkerWatch;
  notifyStarted: () => void;
};

export const createPageHooks = (
  engine: Engine,
  page: Pick<PageHooks, 'workers' | 'notifyStarted'>,
): PageHooks => {
  const { measurePoints } = engine;
  const { measure } = engine.player;
  if (!measurePoints || !measure) {
    throw new Error(
      'The engine has no measure points: build Musetric with frontendMeasure=true from the commit of this measure package',
    );
  }
  return { ...measurePoints, ...page, engine, measure };
};
