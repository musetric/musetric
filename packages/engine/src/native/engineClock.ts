const probeCount = 9;

type Probe = {
  span: number;
  offset: number;
};

const probe = (before: number, native: number, after: number): Probe => ({
  span: after - before,
  offset: native - (before + after) / 2,
});

const closestOffset = (probes: Probe[]) =>
  probes.reduce((best, next) => (next.span < best.span ? next : best), {
    span: Infinity,
    offset: 0,
  }).offset;

type EngineClock = {
  now: () => number;
};

const measureOffset = (clock: EngineClock) =>
  closestOffset(
    Array.from({ length: probeCount }, () => {
      const before = performance.now();
      const native = clock.now();
      return probe(before, native, performance.now());
    }),
  );

type EngineClockWindow = Window & {
  MusetricClock?: EngineClock;
};

export const readEngineClockOffset = (): number | undefined => {
  const target: EngineClockWindow = window;
  const clock = target.MusetricClock;
  return clock ? measureOffset(clock) : undefined;
};

export const probeClockOffset = async (
  readClock: () => Promise<number>,
): Promise<number> => {
  const probes: Probe[] = [];
  for (let index = 0; index < probeCount; index += 1) {
    const before = performance.now();
    const native = await readClock();
    probes.push(probe(before, native, performance.now()));
  }
  return closestOffset(probes);
};
