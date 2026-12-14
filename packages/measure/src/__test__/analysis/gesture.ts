import { type GestureRun } from '../gestureRun.js';

const pressSettleMs = 60;
const goesOnMs = 400;
const goesOnShare = 0.8;
const backMs = 10;
const onwardMs = 80;

export type GestureResult = {
  run: GestureRun;
  pressedAt: number;
  releasedAt: number;
  frameAtPress: number;
  heldFrames: number;
  pressedFrames: number;
  firstHeldMs?: number;
  shownFrame: number;
  movedFrames: number;
  letGoMs?: number;
  glideMs: number;
  onwardMs?: number;
  playsAtEnd: boolean;
  barOff: number;
  tracksOffPx?: number;
};

const presses = ['pointerdown', 'keydown', 'wheel'];
const releases = ['pointerup', 'pointercancel', 'keydown', 'wheel'];

const getMost = (values: readonly number[]) => Math.max(0, ...values);

const getTracksOff = (run: GestureRun) => {
  const { tracksWidth } = run;
  if (tracksWidth === undefined) {
    return undefined;
  }
  return getMost(
    run.frames.flatMap(([, frameIndex, , , , tracks]) =>
      tracks === null
        ? []
        : [Math.abs(tracks - frameIndex / run.frameCount) * tracksWidth],
    ),
  );
};

export const analyzeGesture = (run: GestureRun): GestureResult => {
  const press = run.inputs.find(([, type]) => presses.includes(type));
  const release = run.inputs.findLast(([, type]) => releases.includes(type));
  if (!press || !release) {
    throw new Error('The page saw no press');
  }
  const { frames, frameCount, sampleRate } = run;
  const toMs = (count: number) => (count / sampleRate) * 1000;
  const [pressedAt] = press;
  const [releasedAt] = release;
  const pressed = frames.filter(([at]) => at > pressedAt && at <= releasedAt);
  const settled = pressed.filter(([at]) => at > pressedAt + pressSettleMs);
  const firstHeld = pressed.find(([, , , held]) => held === 1);
  const after = frames.filter(([at]) => at > releasedAt);
  const last = frames.at(-1);
  if (!last || after.length === 0) {
    throw new Error('The page drew no frame after the gesture: show it');
  }
  const letGo = after.find(([, , , held]) => held === 0);
  const glided = after.filter(
    ([at, , , held]) => held === 1 && (letGo === undefined || at < letGo[0]),
  );
  const shown = glided.at(-1) ?? pressed.at(-1) ?? after[0];
  const onward = after.filter(([at]) => letGo !== undefined && at >= letGo[0]);
  const moved = onward.find(([, frameIndex]) => frameIndex !== shown[1]);
  const tail = frames.find(([at]) => at >= last[0] - goesOnMs) ?? last;
  return {
    run,
    pressedAt,
    releasedAt,
    frameAtPress: frames.findLast(([at]) => at <= pressedAt)?.[1] ?? shown[1],
    heldFrames: settled.filter(([, , , held]) => held === 1).length,
    pressedFrames: settled.length,
    firstHeldMs: firstHeld && firstHeld[0] - pressedAt,
    shownFrame: shown[1],
    movedFrames: shown[1] - (firstHeld?.[1] ?? shown[1]),
    letGoMs: letGo && letGo[0] - releasedAt,
    glideMs: glided.length > 0 ? glided[glided.length - 1][0] - releasedAt : 0,
    onwardMs: moved && toMs(moved[1] - shown[1]),
    playsAtEnd:
      last[2] === 1 &&
      toMs(last[1] - tail[1]) > (last[0] - tail[0]) * goesOnShare,
    barOff: getMost(
      frames.flatMap(([, frameIndex, , , bar]) =>
        bar === null ? [] : [Math.abs(bar - frameIndex / frameCount)],
      ),
    ),
    tracksOffPx: getTracksOff(run),
  };
};

export type GestureCheck = (
  result: GestureResult,
  framesPerPixel: number,
) => string | undefined;

const round = (value: number) => Math.round(value * 10) / 10;

export const holds: GestureCheck = ({ heldFrames, pressedFrames }) =>
  heldFrames === pressedFrames && pressedFrames > 0
    ? undefined
    : `held in ${heldFrames} of ${pressedFrames} frames of the press`;

export const neverHolds: GestureCheck = ({ run }) => {
  const held = run.frames.filter(([, , , frozen]) => frozen === 1).length;
  return held === 0 ? undefined : `held the song for ${held} frames`;
};

export const goesOn: GestureCheck = ({ playsAtEnd, onwardMs: from }) => {
  if (!playsAtEnd) {
    return 'the song did not play on';
  }
  return from !== undefined && from >= -backMs && from <= onwardMs
    ? undefined
    : `played on ${from === undefined ? 'from nowhere' : `${round(from)} ms`} past the moment shown`;
};

export const plays: GestureCheck = ({ playsAtEnd }) =>
  playsAtEnd ? undefined : 'the song stands';

export const stops: GestureCheck = ({ run }) =>
  run.frames.at(-1)?.[2] === 0 ? undefined : 'the song plays';

export const seeksNowhere: GestureCheck = ({ run }) =>
  run.seeks.length === 0 ? undefined : `${run.seeks.length} seeks`;

export const glides: GestureCheck = ({ glideMs }) =>
  glideMs > 100 ? undefined : `glided for ${Math.round(glideMs)} ms`;

const compareFrames = (
  found: number,
  expected: number,
  tolerance: number,
  sampleRate: number,
) => {
  const seconds = (frames: number) => `${round(frames / sampleRate)} s`;
  return Math.abs(found - expected) <= tolerance
    ? undefined
    : `${seconds(found)} instead of ${seconds(expected)}`;
};

export const stands: GestureCheck = ({ movedFrames, run }) =>
  compareFrames(movedFrames, 0, run.sampleRate / 1000, run.sampleRate);

export const movesByPixels =
  (read: (run: GestureRun) => number, tolerancePx: number): GestureCheck =>
  ({ movedFrames, run }, framesPerPixel) =>
    compareFrames(
      movedFrames,
      read(run) * framesPerPixel,
      tolerancePx * framesPerPixel,
      run.sampleRate,
    );

export const movesBySong =
  (share: number, tolerancePx: number): GestureCheck =>
  ({ movedFrames, run }) =>
    compareFrames(
      movedFrames,
      share * run.frameCount,
      (tolerancePx / run.place.width) * run.frameCount,
      run.sampleRate,
    );

export const movesTo =
  (share: number): GestureCheck =>
  ({ shownFrame, run }) =>
    compareFrames(
      shownFrame,
      share * run.frameCount,
      run.frameCount / run.place.width,
      run.sampleRate,
    );

const arrowSlackSeconds = 0.15;

export const jumpsBy =
  (seconds: number): GestureCheck =>
  ({ frameAtPress, run }) => {
    const [seek] = run.seeks;
    if (run.seeks.length !== 1) {
      return `${run.seeks.length} seeks instead of one`;
    }
    return compareFrames(
      seek[1] - frameAtPress,
      seconds * run.sampleRate,
      arrowSlackSeconds * run.sampleRate,
      run.sampleRate,
    );
  };

const mostWordLeadSeconds = 0.3;

export const seeksBeforeWord: GestureCheck = ({ run }) => {
  const { seeks, words, sampleRate } = run;
  const sought = seeks.find(([, , origin]) => origin === 'subtitle')?.[1];
  if (sought === undefined || words === undefined) {
    return 'the tap on the word sought nothing';
  }
  const lead = words.fromFrame - sought;
  return lead > 0 && lead <= mostWordLeadSeconds * sampleRate
    ? undefined
    : `sought ${round(lead / sampleRate)} s before the word`;
};

const zoomTolerance = 0.15;

export const zoomsPitch =
  (ratio: number): GestureCheck =>
  ({ run }) => {
    const octaves = ({ minFrequency, maxFrequency }: GestureRun['after']) =>
      Math.log2(maxFrequency / minFrequency);
    const found = octaves(run.before) / octaves(run.after);
    return Math.abs(found / ratio - 1) <= zoomTolerance
      ? undefined
      : `the pitches zoomed ${round(found)} times instead of ${round(ratio)}`;
  };

export const movesPitch: GestureCheck = ({ run }) =>
  run.before.minFrequency === run.after.minFrequency
    ? 'the pitches did not move'
    : undefined;

export const getFramesPerPixel = ({ movedFrames, run }: GestureResult) => {
  const downs = run.inputs.filter(([, type]) => type === 'pointerdown');
  const ups = run.inputs.filter(([, type]) => type === 'pointerup');
  const [, , fromX] = downs[0] ?? [0, '', 0];
  const [, , toX] = ups.at(-1) ?? [0, '', 0];
  return movedFrames / (toX - fromX);
};

export const zoomsTime =
  (ratio: number): GestureCheck =>
  (result, framesPerPixel) => {
    const found = framesPerPixel / getFramesPerPixel(result);
    return Math.abs(found / ratio - 1) <= zoomTolerance
      ? undefined
      : `time zoomed ${round(found)} times instead of ${round(ratio)}`;
  };

export const movesLine: GestureCheck = ({ run }) => {
  const { before, after } = run;
  const moved =
    before.lineX !== undefined && after.lineX !== undefined
      ? after.lineX - before.lineX
      : 0;
  return Math.abs(moved) > 1 ? undefined : 'the cursor line did not move';
};

export const keepsLine: GestureCheck = ({ run }) =>
  run.before.lineX === run.after.lineX ? undefined : 'the cursor line moved';

export const setsLoopOverWords: GestureCheck = ({ run }) => {
  const { words } = run;
  const { range } = run.after;
  if (!range || !words) {
    return 'no loop was set';
  }
  return range.fromFrame <= words.fromFrame && range.toFrame >= words.toFrame
    ? undefined
    : 'the loop does not hold the words';
};

export const setsNoLoop: GestureCheck = ({ run }) =>
  run.after.range ? 'a loop was set' : undefined;

export const opensLoopAtStart: GestureCheck = ({ run }) => {
  const { range } = run.after;
  if (!range) {
    return 'no loop was opened';
  }
  return run.seeks.some(([, frameIndex]) => frameIndex === range.fromFrame)
    ? undefined
    : "the song was not set to the loop's start";
};

export const staysInLoop: GestureCheck = ({ run }) => {
  const { range } = run.before;
  if (!range) {
    return 'no loop is open';
  }
  const outside = run.frames.filter(
    ([, frameIndex]) =>
      frameIndex < range.fromFrame || frameIndex > range.toFrame,
  ).length;
  return outside === 0 ? undefined : `${outside} frames outside the loop`;
};

export const keepsLeastLoop: GestureCheck = ({ run }) => {
  const { range } = run.after;
  const length = range ? (range.toFrame - range.fromFrame) / run.sampleRate : 0;
  return Math.abs(length - 1) < 0.001
    ? undefined
    : `the loop is ${length.toFixed(3)} s long instead of 1 s`;
};

const barSteps = 1000;

export const viewsFollow: GestureCheck = ({ barOff, tracksOffPx }) => {
  if (barOff > 1 / barSteps) {
    return `the progress bar was ${round(barOff * barSteps)} thousandths of the song off`;
  }
  return (tracksOffPx ?? 0) > 1.5
    ? `the tracks were ${round(tracksOffPx ?? 0)} px off`
    : undefined;
};
