export type RenderHistory = {
  outputFrames: Float64Array;
  frameIndices: Float64Array;
  rates: Float64Array;
  push: (outputFrame: number, frameIndex: number, rate: number) => void;
  find: (outputFrame: number) => number;
  first: () => number;
  clear: () => void;
};

export const createRenderHistory = (capacity: number): RenderHistory => {
  const outputFrames = new Float64Array(capacity);
  const frameIndices = new Float64Array(capacity);
  const rates = new Float64Array(capacity);
  let start = 0;
  let size = 0;

  const slot = (index: number) => (start + index) % capacity;

  return {
    outputFrames,
    frameIndices,
    rates,
    push: (outputFrame, frameIndex, rate) => {
      const next = slot(size);
      outputFrames[next] = outputFrame;
      frameIndices[next] = frameIndex;
      rates[next] = rate;
      if (size < capacity) {
        size += 1;
        return;
      }
      start = (start + 1) % capacity;
    },
    find: (outputFrame) => {
      if (size === 0 || outputFrame < outputFrames[slot(0)]) {
        return -1;
      }
      let low = 0;
      let high = size - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (outputFrames[slot(middle)] <= outputFrame) {
          low = middle;
        } else {
          high = middle - 1;
        }
      }
      return slot(low);
    },
    first: () => (size > 0 ? slot(0) : -1),
    clear: () => {
      start = 0;
      size = 0;
    },
  };
};
