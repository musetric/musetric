import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { getRunUpFigure, type RunUp } from './runUp.js';

export const useRunUpFigure = (runUp: RunUp): number | undefined =>
  useEngineClock((clock) =>
    getRunUpFigure(runUp, clock / engine.opened.sampleRate),
  );
