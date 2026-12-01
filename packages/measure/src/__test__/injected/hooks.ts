import {
  type Engine,
  type EngineMeasure,
  type EngineMeasured,
  type EngineMeasurePoints,
} from '@musetric/engine';

export type PageHooks = EngineMeasurePoints & {
  engine: Engine;
  measure: (command: EngineMeasure) => Promise<EngineMeasured>;
};

export const createPageHooks = (engine: Engine): PageHooks => {
  const { measurePoints } = engine;
  const { measure } = engine.player;
  if (!measurePoints || !measure) {
    throw new Error(
      'The engine has no measure points: build Musetric with frontendMeasure=true from the commit of this measure package',
    );
  }
  return { ...measurePoints, engine, measure };
};
