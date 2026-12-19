import { gainOfDb, isPlaying } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import { type MonitorRun } from '../monitorRun.js';
import { type DelayRun, recordDelayTake } from './delay.js';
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
  const startFrame = Math.round(call.startSeconds * sampleRate);
  const { monitorBoostDb, monitorPercent } = store.get();

  const openVoice = async () => {
    engine.monitoring.setBoost(0);
    engine.monitoring.setPercent(
      (call.level / gainOfDb(store.get().voiceLevel.gainDb)) * 100,
    );
    const openedAt = epochNow();
    await engine.monitoring.open();
    const opened = store.get().monitoring;
    const openMs = epochNow() - openedAt;
    return { opened, openMs };
  };

  const readVoice = async () => {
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
  };

  const hearOverSong = async () => {
    player.seek(startFrame, 'player');
    await wait(settleMs);
    await player.play();
    const voice = await openVoice();
    await readVoice();
    return voice;
  };

  const hearOverTake = async () => {
    const voice = await openVoice();
    const take = await recordDelayTake(hooks, {
      projectId: call.projectId,
      startFrame,
      seconds: call.seconds,
      songVolume: 1,
      output: 'silent',
      view: 'notes',
      during: readVoice,
    });
    return { ...voice, take };
  };

  try {
    await setOutput(hooks, 'silent');
    const before = await hooks.measure({});
    const voice: { take?: DelayRun } & Awaited<ReturnType<typeof openVoice>> =
      await (call.record ? hearOverTake() : hearOverSong());
    const after = await hooks.measure({});
    return {
      ...voice,
      sampleRate,
      level: call.level,
      route: call.route,
      stalledAtMs,
      ended: store.get().monitoring,
      underruns: after.underruns - before.underruns,
      windows,
    };
  } finally {
    engine.monitoring.close();
    engine.monitoring.setBoost(monitorBoostDb);
    engine.monitoring.setPercent(monitorPercent);
    await monitoring.simulateRoute(undefined);
    await monitoring.limitDelay(undefined);
    if (isPlaying(store.get())) {
      await player.stop();
    }
  }
};
