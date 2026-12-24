import { getMean, getMedian } from '../dsp/stats.js';
import { type GestureFrame, type GestureRun } from '../gestureRun.js';

const pressSettleMs = 60;
export const glideStepMs = 100;
const goesOnMs = 400;
const goesOnShare = 0.8;

const presses = ['pointerdown', 'keydown', 'wheel'];
const releases = ['pointerup', 'pointercancel', 'keydown', 'wheel'];

const getMost = (values: readonly number[]) => Math.max(0, ...values);

const findInputs = (run: GestureRun) => {
  const press = run.inputs.find((input) => presses.includes(input.type));
  const release = run.inputs.findLast((input) => releases.includes(input.type));
  if (!press || !release) {
    throw new Error('The page saw no press');
  }
  return { pressedAt: press.at, releasedAt: release.at };
};

const readPress = (run: GestureRun, inputs: ReturnType<typeof findInputs>) => {
  const { pressedAt, releasedAt } = inputs;
  const pressed = run.frames.filter(
    (frame) => frame.at > pressedAt && frame.at <= releasedAt,
  );
  const settled = pressed.filter(
    (frame) => frame.at > pressedAt + pressSettleMs,
  );
  return {
    last: pressed.at(-1),
    firstHeld: pressed.find((frame) => frame.held),
    heldFrames: settled.filter((frame) => frame.held).length,
    pressedFrames: settled.length,
  };
};

const readRelease = (run: GestureRun, releasedAt: number) => {
  const after = run.frames.filter((frame) => frame.at > releasedAt);
  const last = after.at(-1);
  if (!last) {
    throw new Error('The page drew no frame after the gesture: show it');
  }
  const letGo = after.find((frame) => !frame.held);
  const glided = after.filter(
    (frame) => frame.held && (!letGo || frame.at < letGo.at),
  );
  const tail =
    run.frames.find((frame) => frame.at >= last.at - goesOnMs) ?? last;
  return {
    first: after[0],
    letGo,
    lastHeld: glided.at(-1),
    onward: letGo ? after.filter((frame) => frame.at >= letGo.at) : [],
    playsAtEnd:
      last.playing &&
      ((last.frameIndex - tail.frameIndex) / run.sampleRate) * 1000 >
        (last.at - tail.at) * goesOnShare,
  };
};

const getViewsOff = (run: GestureRun) => {
  const { frames, frameCount, tracksWidth = 0 } = run;
  const getOff = (view: 'bar' | 'tracks') =>
    frames.flatMap((frame) => {
      const shown = frame[view];
      return shown === undefined
        ? []
        : [Math.abs(shown - frame.frameIndex / frameCount)];
    });
  const bar = getOff('bar');
  return {
    bar: bar.length > 0 ? getMost(bar) : undefined,
    tracksPx: getMost(getOff('tracks')) * tracksWidth,
  };
};

const readFrameAt = (frames: readonly GestureFrame[], at: number) => {
  const next = frames.findIndex((frame) => frame.at >= at);
  if (next <= 0) {
    return undefined;
  }
  const before = frames[next - 1];
  const after = frames[next];
  return (
    before.frameIndex +
    ((after.frameIndex - before.frameIndex) * (at - before.at)) /
      (after.at - before.at)
  );
};

export const glideStartMs = 150;
const glideStartStepMs = 10;

const readGlideStart = (run: GestureRun, releasedAt: number) => {
  const places = Array.from(
    { length: glideStartMs / glideStartStepMs },
    (_, index) =>
      readFrameAt(run.frames, releasedAt + (index + 1) * glideStartStepMs),
  ).filter((place) => place !== undefined);
  return places.length === 0 ? undefined : getMean(places);
};

export type GlideShape = { path: number[]; length: number };

const readGlide = (
  run: GestureRun,
  releasedAt: number,
  lastHeld: GestureFrame | undefined,
): GlideShape | undefined => {
  const from = run.seeks.findLast((seek) => seek.at <= releasedAt)?.frameIndex;
  const early = readGlideStart(run, releasedAt);
  if (!lastHeld || from === undefined || early === undefined) {
    return undefined;
  }
  const scale = early - from;
  if (scale === 0) {
    return undefined;
  }
  const steps = Math.floor((lastHeld.at - releasedAt) / glideStepMs);
  return {
    path: Array.from(
      { length: steps },
      (_, index) =>
        ((readFrameAt(run.frames, releasedAt + (index + 1) * glideStepMs) ??
          from) -
          from) /
        scale,
    ),
    length: (lastHeld.frameIndex - from) / scale,
  };
};

export const readGlideReference = (
  shapes: readonly (GlideShape | undefined)[],
): GlideShape | undefined => {
  const found = shapes.filter((shape) => shape !== undefined);
  if (found.length === 0) {
    return undefined;
  }
  const steps = Math.min(...found.map((shape) => shape.path.length));
  return {
    path: Array.from({ length: steps }, (_, index) =>
      getMedian(found.map((shape) => shape.path[index])),
    ),
    length: getMedian(found.map((shape) => shape.length)),
  };
};

export const analyzeGesture = (run: GestureRun) => {
  const inputs = findInputs(run);
  const { pressedAt, releasedAt } = inputs;
  const press = readPress(run, inputs);
  const release = readRelease(run, releasedAt);
  const { firstHeld } = press;
  const { letGo, lastHeld } = release;
  const shown = lastHeld ?? press.last ?? release.first;
  const before = run.frames.findLast((frame) => frame.at <= pressedAt);
  const moved = release.onward.find(
    (frame) => frame.frameIndex !== shown.frameIndex,
  );
  return {
    run,
    frameAtPress: (before ?? shown).frameIndex,
    heldFrames: press.heldFrames,
    pressedFrames: press.pressedFrames,
    firstHeldMs: firstHeld && firstHeld.at - pressedAt,
    shownFrame: shown.frameIndex,
    movedFrames: firstHeld ? shown.frameIndex - firstHeld.frameIndex : 0,
    letGoMs: letGo && letGo.at - releasedAt,
    glideMs: lastHeld ? lastHeld.at - releasedAt : 0,
    glide: readGlide(run, releasedAt, lastHeld),
    onwardMs:
      moved && ((moved.frameIndex - shown.frameIndex) / run.sampleRate) * 1000,
    playsAtEnd: release.playsAtEnd,
    off: getViewsOff(run),
  };
};

export type GestureResult = ReturnType<typeof analyzeGesture>;
