import { pushWithin, trimmedMean } from './clockReadings.es.js';

const offsetWindow = 30;
const standSeconds = 0.05;

export type OutputContextOffset = {
  clear: () => void;
  push: (currentTime: number, wallSeconds: number) => void;
  read: () => number;
};

export const createOutputContextOffset = (): OutputContextOffset => {
  const offsets: number[] = [];
  let renderedTime: number | undefined = undefined;
  let renderedAt = 0;
  let stood = false;

  const clear = () => {
    offsets.length = 0;
  };

  return {
    clear,
    push: (currentTime, wallSeconds) => {
      if (currentTime !== renderedTime) {
        renderedTime = currentTime;
        renderedAt = wallSeconds;
        if (stood) {
          stood = false;
          clear();
        }
      } else if (wallSeconds - renderedAt >= standSeconds) {
        stood = true;
        clear();
      }
      const offset = currentTime - wallSeconds;
      if (offsets.length > 0 && Math.max(...offsets) - offset >= standSeconds) {
        clear();
      }
      pushWithin(offsets, offset, offsetWindow);
    },
    read: () => trimmedMean(offsets),
  };
};
