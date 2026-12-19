import {
  type Engine,
  getCalibrationNeeded,
  isPlaying,
  isRecording,
} from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import {
  type CleaningReading,
  type CleaningRun,
  type CleaningWindow,
} from '../cleaningRun.js';
import {
  findPlaybackButton,
  findPlayButton,
  findRecordButton,
  readNotices,
  tapAt,
} from './controls.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { setOutput } from './output.js';
import { waitForProject } from './project.js';
import { watchProtocol } from './protocol.js';
import { epochNow, wait, waitUntil } from './samples.js';
import {
  applySettings,
  saveSettings,
  withTemporaryRecording,
} from './temporaryTake.js';

const startMs = 3000;
const stopMs = 3000;
const readEveryMs = 500;
const landMs = 15_000;
const cleanMs = 180_000;
const quietMs = 2000;

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

type Measured = Omit<CleaningReading, 'ms'> & {
  callbackTimes: CleaningWindow['callbackTimesFirst'];
};

const readMeasured = async (hooks: PageHooks): Promise<Measured> => {
  const measured = await hooks.measure({});
  const {
    underruns,
    longestCallbackMicros,
    callbackTimes,
    inputLostFrames,
    inputOverruns,
    cleaningsStarted,
    cleaningsDone,
  } = measured;
  if (
    longestCallbackMicros === undefined ||
    callbackTimes === undefined ||
    inputLostFrames === undefined ||
    inputOverruns === undefined ||
    cleaningsStarted === undefined ||
    cleaningsDone === undefined
  ) {
    throw new Error(
      'The engine gives no times of its callbacks, counts of its microphone or of the cleanings: run the app built with the cargo feature measure',
    );
  }
  return {
    underruns,
    longestCallbackMicros,
    callbackTimes,
    inputLostFrames,
    inputOverruns,
    cleaningsStarted,
    cleaningsDone,
  };
};

const cleaningsLeft = (measured: Measured) =>
  measured.cleaningsStarted > measured.cleaningsDone;

const waitForQuietHost = async (hooks: PageHooks) => {
  const deadline = epochNow() + cleanMs;
  let quietSince = epochNow();
  while (epochNow() - quietSince < quietMs) {
    if (epochNow() > deadline) {
      throw new Error(
        `The host kept cleaning for ${cleanMs / 1000} s before the measure`,
      );
    }
    await wait(readEveryMs);
    if (cleaningsLeft(await readMeasured(hooks))) {
      quietSince = epochNow();
    }
  }
};

type WindowEnd = CleaningWindow['endedBy'] | undefined;

const readWindow = async (
  hooks: PageHooks,
  kind: CleaningWindow['kind'],
  ends: (measured: Measured, ms: number) => WindowEnd,
): Promise<CleaningWindow> => {
  const since = epochNow();
  const first = await readMeasured(hooks);
  const readings: CleaningReading[] = [];
  const push = (measured: Measured) => {
    const { callbackTimes, ...counts } = measured;
    readings.push({ ms: epochNow() - since, ...counts });
    return callbackTimes;
  };
  const callbackTimesFirst = push(first);
  let callbackTimesLast = callbackTimesFirst;
  let endedBy: WindowEnd = undefined;
  while (endedBy === undefined) {
    await wait(readEveryMs);
    const measured = await readMeasured(hooks);
    callbackTimesLast = push(measured);
    endedBy = ends(measured, epochNow() - since);
  }
  return {
    kind,
    endedBy,
    notice: readNotices(),
    readings,
    callbackTimesFirst,
    callbackTimesLast,
  };
};

type CleaningSteps = {
  hooks: PageHooks;
  input: InputBridge['send'];
  seconds: number;
};

const stopTake = async (steps: CleaningSteps) => {
  const { engine } = steps.hooks;
  await steps.input(tapAt(findPlaybackButton(true)));
  if (!(await waitUntil(() => !isRecording(engine.store.get()), stopMs))) {
    throw new Error('A tap on Stop did not end the take');
  }
};

const recordWindow = async (
  steps: CleaningSteps,
  kind: CleaningWindow['kind'],
): Promise<CleaningWindow> => {
  const { engine } = steps.hooks;
  await steps.input(tapAt(findRecordButton()));
  if (!(await waitUntil(() => isRecording(engine.store.get()), startMs))) {
    throw new Error(`A tap on Record started no take: ${readNotices()}`);
  }
  const window = await readWindow(steps.hooks, kind, (_, ms) =>
    ms >= steps.seconds * 1000 ? 'stop' : undefined,
  );
  await stopTake(steps);
  return window;
};

const waitForCleaningStart = async (hooks: PageHooks, before: number) => {
  const deadline = epochNow() + landMs;
  while (epochNow() < deadline) {
    if ((await readMeasured(hooks)).cleaningsStarted > before) {
      return;
    }
    await wait(readEveryMs / 5);
  }
  throw new Error(
    `The host began no cleaning ${landMs / 1000} s after the take on the speaker: the take was not heard with the song`,
  );
};

const stopPlaying = async (engine: Engine) => {
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
};

const playWindow = async (steps: CleaningSteps): Promise<CleaningWindow> => {
  const { hooks, input } = steps;
  const { engine } = hooks;
  await input(tapAt(findPlayButton()));
  if (!(await waitUntil(() => isPlaying(engine.store.get()), startMs))) {
    throw new Error('A tap on Play did not start the song');
  }
  const window = await readWindow(
    hooks,
    'playWhileCleaning',
    (measured, ms) => {
      if (!cleaningsLeft(measured)) {
        return 'cleaned';
      }
      if (!isPlaying(engine.store.get())) {
        return 'songEnd';
      }
      return ms >= cleanMs ? 'timeout' : undefined;
    },
  );
  await stopPlaying(engine);
  return window;
};

export const measureCleaning = async (
  hooks: PageHooks,
  options: MeasureCalls['cleaning'],
  input: InputBridge['send'],
): Promise<CleaningRun> => {
  const { engine } = hooks;
  const { projectId, seconds } = options;
  await waitForProject(engine);
  await stopPlaying(engine);
  const calibrationSkipped = getCalibrationNeeded(engine.store.get());
  const saved = saveSettings(engine);
  const finishProtocol = watchProtocol(hooks);
  const undoSkip = calibrationSkipped ? hooks.skipCalibration() : undefined;
  const steps = { hooks, input, seconds };
  const run: Omit<CleaningRun, 'protocol'> = {
    calibrationSkipped,
    seconds,
    sampleRate: engine.opened.sampleRate,
    windows: [],
  };
  try {
    await withTemporaryRecording(engine, projectId, async () => {
      try {
        await setOutput(hooks, 'silent');
        await waitForQuietHost(hooks);
        const before = (await readMeasured(hooks)).cleaningsStarted;
        run.windows.push(await recordWindow(steps, 'take'));
        await waitForCleaningStart(hooks, before);
        run.windows.push(await recordWindow(steps, 'takeWhileCleaning'));
        run.windows.push(await playWindow(steps));
        await waitForQuietHost(hooks);
      } catch (error) {
        run.failed = describe(error);
        await stopPlaying(engine);
      }
    });
  } finally {
    undoSkip?.();
    applySettings(engine, saved);
  }
  return { ...run, protocol: await finishProtocol() };
};
