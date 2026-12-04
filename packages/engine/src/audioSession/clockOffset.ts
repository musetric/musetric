const probeCount = 9;

export const probeClockOffset = async (
  readClock: () => Promise<number>,
): Promise<number> => {
  let bestSpan = Infinity;
  let offset = 0;
  for (let index = 0; index < probeCount; index += 1) {
    const before = performance.now();
    const native = await readClock();
    const after = performance.now();
    if (after - before < bestSpan) {
      bestSpan = after - before;
      offset = native - (before + after) / 2;
    }
  }
  return offset;
};
