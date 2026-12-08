import { type Engine, getCalibrationNeeded, isPlaying } from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import {
  findPlayButton,
  findRecordButton,
  readNotices,
  tapAt,
  waitForLink,
} from './controls.js';
import { type PageHooks } from './hooks.js';
import { type InputBridge } from './input.js';
import { setOutput } from './output.js';
import { readProjectId, waitForProject } from './project.js';
import { type ProtocolTraffic, watchProtocol } from './protocol.js';
import { epochNow, wait } from './samples.js';
import {
  applySettings,
  readTakePieces,
  saveSettings,
  type TakePiece,
  withTemporaryRecording,
} from './temporaryTake.js';

const pollMs = 50;
const settleMs = 300;
const armMs = 2000;
const triedPasses = 3;
const triedSlackMs = 5000;
const pickMs = 2000;
const insertMs = 10_000;
const watchSeconds = 3;
const replaySeconds = 2;
const leaveMs = 10_000;
const reopenSeconds = 1;

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const waitUntil = async (check: () => boolean, timeoutMs: number) => {
  const since = epochNow();
  while (!check()) {
    if (epochNow() - since > timeoutMs) {
      return false;
    }
    await wait(pollMs);
  }
  return true;
};

type PlayerMoment = [
  ms: number,
  frame: number,
  playing: number,
  player: string,
  notice: string,
];

const readMoment = (engine: Engine, since: number): PlayerMoment => {
  const state = engine.store.get();
  return [
    epochNow() - since,
    engine.position.read(),
    isPlaying(state) ? 1 : 0,
    state.statuses.player,
    readNotices(),
  ];
};

const watchPlayer = async (engine: Engine, seconds: number) => {
  const since = epochNow();
  const moments = [readMoment(engine, since)];
  while (epochNow() - since < seconds * 1000) {
    await wait(pollMs);
    moments.push(readMoment(engine, since));
  }
  return moments;
};

type TriedLoop = {
  number: number;
  startFrame: number;
  frameCount: number;
  endedMs: number;
};

export type TriesRun = {
  sampleRate: number;
  latencySource: string;
  calibrationSkipped: boolean;
  fromFrame: number;
  toFrame: number;
  asked: number;
  tries: TriedLoop[];
  failed?: string;
  playingAtInsert?: boolean;
  inserted?: boolean;
  insertMs?: number;
  afterInsert: PlayerMoment[];
  stopError?: string;
  replayError?: string;
  replay: PlayerMoment[];
  piecesError?: string;
  pieces: Omit<TakePiece, 'blobId'>[];
  reopenError?: string;
  reopened: PlayerMoment[];
  reopenReplayError?: string;
  reopenReplay: PlayerMoment[];
  protocol: ProtocolTraffic;
};

type TriesSteps = {
  hooks: PageHooks;
  input: InputBridge['send'];
  run: Omit<TriesRun, 'protocol'>;
};

const tapRecord = async (steps: TriesSteps) => {
  const { engine } = steps.hooks;
  await setOutput(steps.hooks, 'silent');
  await steps.input(tapAt(findRecordButton()));
  const armed = await waitUntil(
    () => engine.store.get().loopTryPhase !== undefined,
    armMs,
  );
  if (armed) {
    return;
  }
  throw new Error(
    getCalibrationNeeded(engine.store.get())
      ? 'The page asks for a calibration before a try: run measure:timing --calibrate first'
      : 'A tap on Record did not arm a try',
  );
};

const recordTries = async (steps: TriesSteps) => {
  const { hooks, run } = steps;
  const { engine } = hooks;
  const startedAt = epochNow();
  const loopMs = ((run.toFrame - run.fromFrame) / run.sampleRate) * 1000;
  const undoSkip = run.calibrationSkipped ? hooks.skipCalibration() : undefined;
  try {
    for (let count = 1; count <= run.asked; count += 1) {
      await tapRecord(steps);
      const ended = await waitUntil(
        () => {
          const { loopTries, loopTryPhase } = engine.store.get();
          return loopTries.length >= count && loopTryPhase === undefined;
        },
        loopMs * triedPasses + triedSlackMs,
      );
      const tried = engine.store.get().loopTries.at(-1);
      if (!ended || !tried) {
        throw new Error(`Try ${count} did not end`);
      }
      run.tries.push({
        number: tried.number,
        startFrame: tried.startFrame,
        frameCount: tried.frameCount,
        endedMs: epochNow() - startedAt,
      });
    }
  } finally {
    undoSkip?.();
  }
};

const findKeepButton = (group: Element) => {
  for (
    let parent = group.parentElement;
    parent;
    parent = parent.parentElement
  ) {
    const button = parent.querySelector('button.MuiButton-contained');
    if (button) {
      return button;
    }
  }
  throw new Error('The page shows no button to keep the try');
};

const keepFirstTry = async (steps: TriesSteps) => {
  const { hooks, input, run } = steps;
  const { engine } = hooks;
  const first = engine.store.get().loopTries.at(0);
  if (!first) {
    throw new Error('The loop has no try to put into the recording');
  }
  const toggle = document.querySelector(`button[value="${first.id}"]`);
  if (!toggle) {
    throw new Error('The page shows no button of the first try');
  }
  await input(tapAt(toggle));
  if (
    !(await waitUntil(
      () => engine.store.get().loopSelectedTryId === first.id,
      pickMs,
    ))
  ) {
    throw new Error('A tap on the first try did not choose it');
  }
  const group = toggle.closest('[role="group"]');
  if (!group) {
    throw new Error('The button of the first try is in no group');
  }
  const keep = findKeepButton(group);
  run.playingAtInsert = isPlaying(engine.store.get());
  const insertAt = epochNow();
  await input(tapAt(keep));
  run.inserted = await waitUntil(
    () => engine.store.get().loopStage === undefined,
    insertMs,
  );
  run.insertMs = epochNow() - insertAt;
  run.afterInsert = await watchPlayer(engine, watchSeconds);
};

const stopPlayer = async (engine: Engine, run: TriesSteps['run']) => {
  try {
    await engine.player.stop();
  } catch (error) {
    run.stopError ??= describe(error);
  }
};

const watchTries = async (steps: TriesSteps): Promise<ProtocolTraffic> => {
  const { hooks, run } = steps;
  const finishProtocol = watchProtocol(hooks);
  try {
    await recordTries(steps);
    await keepFirstTry(steps);
  } catch (error) {
    run.failed = describe(error);
  }
  await stopPlayer(hooks.engine, run);
  return finishProtocol();
};

type Replay = { error?: string; moments: PlayerMoment[] };

const tapPlay = async (steps: TriesSteps): Promise<Replay> => {
  const { hooks, input, run } = steps;
  const { engine } = hooks;
  await wait(settleMs);
  let error: string | undefined = undefined;
  try {
    await setOutput(hooks, 'silent');
    await input(tapAt(findPlayButton()));
  } catch (tapError) {
    error = describe(tapError);
  }
  const moments = await watchPlayer(engine, replaySeconds);
  await stopPlayer(engine, run);
  return { error, moments };
};

const waitForLeft = async (engine: Engine) => {
  const left = await waitUntil(
    () =>
      readProjectId() === undefined &&
      engine.store.get().statuses.project !== 'success',
    leaveMs,
  );
  if (!left) {
    throw new Error('A tap on the home button did not leave the project');
  }
};

const reopenProject = async (steps: TriesSteps, projectId: number) => {
  const { hooks, input, run } = steps;
  const { engine } = hooks;
  try {
    await input(tapAt(await waitForLink('/', 'home')));
    await waitForLeft(engine);
    await input(
      tapAt(await waitForLink(`/project/${projectId}`, 'of the project')),
    );
    await waitForProject(engine);
  } catch (error) {
    run.reopenError = describe(error);
  }
  run.reopened = await watchPlayer(engine, reopenSeconds);
  if (readProjectId() !== projectId) {
    return;
  }
  const replay = await tapPlay(steps);
  run.reopenReplayError = replay.error;
  run.reopenReplay = replay.moments;
};

const readLoop = (engine: Engine, options: MeasureCalls['tries']) => {
  const { sampleRate } = engine.opened;
  const { frameCount } = engine.store.get();
  if (frameCount === undefined) {
    throw new Error('The project has no frame count');
  }
  const fromFrame = Math.round(options.startSeconds * sampleRate);
  const toFrame = Math.round(
    (options.startSeconds + options.loopSeconds) * sampleRate,
  );
  if (toFrame > frameCount) {
    throw new Error(
      'The song is too short for the loop: choose an earlier --start or a shorter --loop',
    );
  }
  return { sampleRate, fromFrame, toFrame };
};

export const measureLoopTries = async (
  hooks: PageHooks,
  options: MeasureCalls['tries'],
  input: InputBridge['send'],
): Promise<TriesRun> => {
  const { engine } = hooks;
  const { projectId } = options;
  await waitForProject(engine);
  if (engine.store.get().loopStage !== undefined) {
    throw new Error(
      'A loop is open in the page: close it first, opening another would drop its tries',
    );
  }
  if (isPlaying(engine.store.get())) {
    await engine.player.stop();
  }
  const { sampleRate, fromFrame, toFrame } = readLoop(engine, options);
  const calibrationSkipped = getCalibrationNeeded(engine.store.get());
  const saved = saveSettings(engine);
  return withTemporaryRecording(engine, projectId, async (recordingId) => {
    const run: Omit<TriesRun, 'protocol'> = {
      sampleRate,
      latencySource: engine.store.get().latencySource,
      calibrationSkipped,
      fromFrame,
      toFrame,
      asked: options.tries,
      tries: [],
      afterInsert: [],
      replay: [],
      pieces: [],
      reopened: [],
      reopenReplay: [],
    };
    const steps = { hooks, input, run };
    try {
      applySettings(engine, { ...saved, tempoRatio: 1 });
      engine.player.openLoop({ fromFrame, toFrame });
      const protocol = await watchTries(steps);
      const replay = await tapPlay(steps);
      run.replayError = replay.error;
      run.replay = replay.moments;
      try {
        const pieces = await readTakePieces(projectId, recordingId, sampleRate);
        run.pieces = pieces.map((piece) => ({
          songStartFrame: piece.songStartFrame,
          frameCount: piece.frameCount,
          tempo: piece.tempo,
        }));
      } catch (error) {
        run.piecesError = describe(error);
      }
      await reopenProject(steps, projectId);
      return { ...run, protocol };
    } finally {
      if (engine.store.get().loopStage !== undefined) {
        engine.player.closeLoop();
      }
      applySettings(engine, saved);
    }
  });
};
