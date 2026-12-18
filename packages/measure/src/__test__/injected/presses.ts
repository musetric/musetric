import {
  type Engine,
  getCalibrationNeeded,
  isPlaying,
  isRecording,
  isTransportBusy,
} from '@musetric/engine';
import { type MeasureCalls } from '../calls.js';
import { type Press, type Presses, type PressesRun } from '../pressesRun.js';
import { type PageHooks } from './hooks.js';
import { setOutput } from './output.js';
import { waitForProject } from './project.js';
import { epochNow, wait, waitUntil } from './samples.js';
import { readTakePieces, withTemporaryRecording } from './temporaryTake.js';

const seekSettleMs = 600;
const endMs = 3500;
const standMs = 20_000;
const sentMs = 2500;

const describe = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const keepBusy = (seconds: number) => {
  const until = epochNow() + seconds * 1000;
  while (epochNow() < until);
};

const createPressing = (engine: Engine, projectId: number) => {
  const { player } = engine;
  const { sampleRate } = engine.opened;
  const refused: string[] = [];
  let hold: ReturnType<typeof player.hold> | undefined = undefined;
  const call = (pressed: Promise<void>, name: string) => {
    void pressed.catch((error: unknown) => {
      refused.push(`${name}: ${describe(error)}`);
    });
  };
  const releaseHold = () => {
    hold?.release();
    hold = undefined;
  };
  const press = (step: Press) => {
    if (step.press === 'seek') {
      player.seek(
        Math.round(step.toSeconds * sampleRate),
        hold ? 'hold' : 'player',
      );
      return;
    }
    if (step.press === 'busy') {
      keepBusy(step.seconds);
      return;
    }
    if (step.press === 'hold') {
      hold = player.hold('player');
      return;
    }
    if (step.press === 'release') {
      releaseHold();
      return;
    }
    call(
      step.press === 'record' ? player.record(projectId) : player[step.press](),
      step.press,
    );
  };
  return { refused, press, releaseHold };
};

const watchFrames = (engine: Engine) => {
  const frames: PressesRun['frames'] = [];
  let watching = true;
  const read = () => {
    if (!watching) {
      return;
    }
    const state = engine.store.get();
    frames.push({
      at: epochNow(),
      frameIndex: engine.position.read(),
      playing: isPlaying(state),
      recording: isRecording(state),
    });
    requestAnimationFrame(read);
  };
  requestAnimationFrame(read);
  return {
    frames,
    stop: () => {
      watching = false;
    },
  };
};

const stopAll = async (engine: Engine) => {
  const { player, store } = engine;
  const stands = () => {
    const state = store.get();
    return !isPlaying(state) && !isRecording(state) && !isTransportBusy(state);
  };
  if (stands()) {
    return;
  }
  if (isRecording(store.get())) {
    await player.stopRecording();
  }
  await player.stop();
  if (!(await waitUntil(stands, standMs))) {
    throw new Error('The player did not stop after the presses');
  }
};

const runPresses = async (
  engine: Engine,
  projectId: number,
  presses: readonly Press[],
) => {
  const pressing = createPressing(engine, projectId);
  const pressed: PressesRun['pressed'] = [];
  const watch = watchFrames(engine);
  try {
    let due = epochNow();
    for (const step of presses) {
      due += step.afterMs;
      if (due > epochNow()) {
        await wait(due - epochNow());
      }
      pressed.push({
        at: epochNow(),
        press: step.press,
        frameIndex: engine.position.read(),
        toFrame:
          step.press === 'seek'
            ? Math.round(step.toSeconds * engine.opened.sampleRate)
            : undefined,
      });
      pressing.press(step);
      due = Math.max(due, epochNow());
    }
    await wait(endMs);
  } finally {
    pressing.releaseHold();
    watch.stop();
  }
  const state = engine.store.get();
  return {
    pressed,
    frames: watch.frames,
    refused: pressing.refused,
    ended: {
      playing: isPlaying(state),
      recording: isRecording(state),
      player: state.statuses.player,
      refusal: state.takeRefusal,
    },
  };
};

const readLoop = (engine: Engine, options: Presses) => {
  const { sampleRate } = engine.opened;
  const { startSeconds, loopSeconds } = options;
  return loopSeconds === undefined
    ? undefined
    : {
        fromFrame: Math.round(startSeconds * sampleRate),
        toFrame: Math.round((startSeconds + loopSeconds) * sampleRate),
      };
};

export const measurePresses = async (
  hooks: PageHooks,
  call: MeasureCalls['presses'],
): Promise<PressesRun> => {
  const { engine } = hooks;
  const { player, store } = engine;
  const { sampleRate } = engine.opened;
  const { projectId, presses: options } = call;
  await waitForProject(engine);
  await stopAll(engine);
  const { frameCount } = store.get();
  if (frameCount === undefined) {
    throw new Error('The project has no frame count');
  }
  const loop = readLoop(engine, options);
  const recorded = options.presses.some((step) => step.press === 'record');
  const undoSkip = getCalibrationNeeded(store.get())
    ? hooks.skipCalibration()
    : undefined;
  try {
    return await withTemporaryRecording(
      engine,
      projectId,
      async (recordingId) => {
        await setOutput(hooks, 'silent');
        player.setRange(loop);
        player.seek(Math.round(options.startSeconds * sampleRate), 'player');
        await wait(Math.max(seekSettleMs, options.restSeconds * 1000));
        try {
          const run = await runPresses(engine, projectId, options.presses);
          await stopAll(engine);
          await wait(recorded ? sentMs : 0);
          const pieces = await readTakePieces(
            projectId,
            recordingId,
            sampleRate,
          );
          return {
            ...run,
            sampleRate,
            frameCount,
            loop,
            pieces: pieces.map((piece) => ({
              songStartFrame: piece.songStartFrame,
              frameCount: piece.frameCount,
              tempo: piece.tempo,
            })),
          };
        } finally {
          await stopAll(engine);
          player.setRange(undefined);
        }
      },
    );
  } finally {
    undoSkip?.();
  }
};
