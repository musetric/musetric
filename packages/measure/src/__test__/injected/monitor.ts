import { isPlaying } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import { type MonitorRun } from '../monitorRun.js';
import { type PageHooks } from './hooks.js';
import { setOutput } from './output.js';
import { epochNow, wait } from './samples.js';

const settleMs = 300;
const windowMs = 500;

const unmonitored =
  'The engine of this page measures no voice: only the native engine of a measure build monitors it';

type MonitoringMeasure = NonNullable<PageHooks['monitoring']>;

export const measureMonitor = async (
  hooks: PageHooks,
  call: MeasureCalls['monitor'],
): Promise<MonitorRun> => {
  const { engine, monitoring } = hooks;
  if (!monitoring) {
    throw new Error(unmonitored);
  }
  const { player, store } = engine;
  const { sampleRate } = engine.opened;
  if (isPlaying(store.get())) {
    await player.stop();
    await wait(settleMs);
  }
  engine.monitoring.close();
  await monitoring.simulateRoute(call.route);
  await monitoring.limitDelay(call.mostDelayMs);
  const windows: (Awaited<ReturnType<MonitoringMeasure['levels']>> & {
    atMs: number;
  })[] = [];
  let stalledAtMs: number | undefined = undefined;
  try {
    player.seek(Math.round(call.startSeconds * sampleRate), 'player');
    await wait(settleMs);
    await setOutput(hooks, 'silent');
    await player.play();
    const openedAt = epochNow();
    await engine.monitoring.open();
    const opened = store.get().monitoring;
    const openMs = epochNow() - openedAt;
    await monitoring.setLevel(call.level);
    await monitoring.levels();
    const startedAt = epochNow();
    const elapsed = () => epochNow() - startedAt;
    while (elapsed() < call.seconds * 1000) {
      if (
        call.stallSeconds !== undefined &&
        stalledAtMs === undefined &&
        elapsed() >= call.stallSeconds * 1000
      ) {
        await monitoring.stallInput(call.stallFrames);
        stalledAtMs = elapsed();
      }
      await wait(windowMs);
      windows.push({ ...(await monitoring.levels()), atMs: elapsed() });
    }
    return {
      sampleRate,
      level: call.level,
      route: call.route,
      opened,
      openMs,
      stalledAtMs,
      ended: store.get().monitoring,
      windows,
    };
  } finally {
    engine.monitoring.close();
    await monitoring.simulateRoute(undefined);
    await monitoring.limitDelay(undefined);
    if (isPlaying(store.get())) {
      await player.stop();
    }
  }
};
