const probeCount = 9;

type EngineClock = {
  now: () => number;
};

const measureOffset = (clock: EngineClock) => {
  let bestSpan = Infinity;
  let offset = 0;
  for (let index = 0; index < probeCount; index += 1) {
    const before = performance.now();
    const native = clock.now();
    const after = performance.now();
    if (after - before < bestSpan) {
      bestSpan = after - before;
      offset = native - (before + after) / 2;
    }
  }
  return offset;
};

type EngineClockWindow = Window & {
  MusetricClock?: EngineClock;
};

export const readEngineClockOffset = (): number | undefined => {
  const target: EngineClockWindow = window;
  const clock = target.MusetricClock;
  return clock ? measureOffset(clock) : undefined;
};
