import { pushWithin, trimmedMean } from './clockReadings.es.js';
import { type Heard } from './outputClockBasis.js';

const offsetWindow = 30;

export type OutputContextOffset = {
  restart: () => void;
  clear: () => void;
  push: (heard: Heard, offset: number) => void;
  read: () => number;
};

export const createOutputContextOffset = (): OutputContextOffset => {
  const offsets: number[] = [];
  let firstHeardMs: number | undefined = undefined;
  let heardMoves = false;

  const clear = () => {
    offsets.length = 0;
  };

  const followHeard = (heard: Heard) => {
    if (heardMoves || !heard.reported) {
      return;
    }
    if (firstHeardMs === undefined) {
      firstHeardMs = heard.performanceMs;
    } else if (heard.performanceMs !== firstHeardMs) {
      heardMoves = true;
      clear();
    }
  };

  return {
    restart: () => {
      clear();
      firstHeardMs = undefined;
      heardMoves = false;
    },
    clear,
    push: (heard, offset) => {
      followHeard(heard);
      pushWithin(offsets, offset, offsetWindow);
    },
    read: () => trimmedMean(offsets),
  };
};
