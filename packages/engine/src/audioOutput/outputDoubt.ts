import { median, trimmed } from './clockReadings.es.js';

const jumpSeconds = 0.25;
const longestDelaySeconds = 3;
const standMs = 1000;
const standSeconds = 0.025;

type ToldDelay = {
  renderAhead: number;
  atMs: number;
};

export type OutputDoubtAnswer = 'trusted' | 'doubted' | 'stood';

export type OutputDoubt = {
  hear: (told: ToldDelay, trusted: number | undefined) => OutputDoubtAnswer;
  forget: () => void;
};

export const createOutputDoubt = (): OutputDoubt => {
  const doubted: ToldDelay[] = [];

  const forget = () => {
    doubted.length = 0;
  };

  const isDoubtful = (renderAhead: number, trusted: number | undefined) =>
    renderAhead > longestDelaySeconds ||
    (trusted !== undefined && Math.abs(renderAhead - trusted) > jumpSeconds);

  const stands = (nowMs: number) => {
    if (nowMs - doubted[0].atMs < standMs) {
      return false;
    }
    while (doubted.length > 1 && nowMs - doubted[1].atMs >= standMs) {
      doubted.shift();
    }
    const values = doubted.map((told) => told.renderAhead);
    const middle = median(values);
    return (
      middle <= longestDelaySeconds &&
      trimmed(values).every((value) => Math.abs(value - middle) < standSeconds)
    );
  };

  return {
    hear: (told, trusted) => {
      if (doubted.length === 0 && !isDoubtful(told.renderAhead, trusted)) {
        return 'trusted';
      }
      doubted.push(told);
      if (!stands(told.atMs)) {
        return 'doubted';
      }
      forget();
      return 'stood';
    },
    forget,
  };
};
