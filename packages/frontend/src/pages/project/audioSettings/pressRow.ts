const pressCount = 5;
const mostPauseMs = 1000;

export const createPressRow = (onFull: () => void): (() => void) => {
  let count = 0;
  let pressedAt = 0;
  return () => {
    const now = performance.now();
    count = now - pressedAt <= mostPauseMs ? count + 1 : 1;
    pressedAt = now;
    if (count === pressCount) {
      count = 0;
      onFull();
    }
  };
};
