import { type GestureRun, type GestureView } from '../gestureRun.js';
import { type GestureResult, type GlideShape, glideStepMs } from './gesture.js';

const round = (value: number) => Math.round(value * 10) / 10;

export type GestureReference = {
  framesPerPixel: number;
  glide: GlideShape | undefined;
};

export type GestureCheck = (
  result: GestureResult,
  reference: GestureReference,
) => string | undefined;

export const holds: GestureCheck = (result) =>
  result.heldFrames === result.pressedFrames && result.pressedFrames > 0
    ? undefined
    : `held in ${result.heldFrames} of ${result.pressedFrames} frames of the press`;

export const neverHolds: GestureCheck = (result) => {
  const held = result.run.frames.filter((frame) => frame.held).length;
  return held === 0 ? undefined : `held the song for ${held} frames`;
};

const backMs = 10;
const onwardMs = 80;

export const goesOn: GestureCheck = (result) => {
  if (!result.playsAtEnd) {
    return 'the song did not play on';
  }
  const { onwardMs: from = Number.NaN } = result;
  return from >= -backMs && from <= onwardMs
    ? undefined
    : `played on ${round(from)} ms past the moment shown`;
};

export const plays: GestureCheck = (result) =>
  result.playsAtEnd ? undefined : 'the song stands';

export const stops: GestureCheck = (result) =>
  result.run.frames.at(-1)?.playing ? 'the song plays' : undefined;

export const seeksNowhere: GestureCheck = (result) => {
  const sought = result.run.seeks.filter((seek) => seek.origin !== 'hold');
  return sought.length === 0 ? undefined : `${sought.length} seeks`;
};

const leastGlideMs = 100;

export const glides: GestureCheck = (result) =>
  result.glideMs > leastGlideMs
    ? undefined
    : `glided for ${Math.round(result.glideMs)} ms`;

const noPress = 'nothing was pressed while it glided';
const switchAtOnceMs = 150;
const glidePathShare = 0.03;
const glideLengthShare = 0.1;
const glideEndSoundMs = 150;
const glideEndSoundSeconds = 0.01;

const readGlideEnd = (run: GestureRun, pressedAt: number) => {
  const letGo = run.frames.find((frame) => frame.at > pressedAt && !frame.held);
  const lastHeld = letGo && run.frames.findLast((frame) => frame.at < letGo.at);
  return letGo && lastHeld && { letGo, lastHeld };
};

const findSound = (run: GestureRun, pressedAt: number) =>
  run.sounds.find((sound) => sound.at >= pressedAt && sound.rate !== 0);

const showPlaying = (playing: boolean) => (playing ? 'playing' : 'stopped');

export const switchesAtOnce =
  (playing: boolean): GestureCheck =>
  (result) => {
    const { run } = result;
    const { pressedAt } = run;
    if (pressedAt === undefined) {
      return noPress;
    }
    const shown = showPlaying(playing);
    const switched = run.frames.find(
      (frame) => frame.at >= pressedAt && frame.playing === playing,
    );
    if (!switched) {
      return `the song was never shown ${shown}`;
    }
    if (switched.at - pressedAt > switchAtOnceMs) {
      return `showed ${shown} ${round(switched.at - pressedAt)} ms after the press`;
    }
    return run.frames.some(
      (frame) => frame.at > switched.at && frame.playing !== playing,
    )
      ? `the song was shown ${showPlaying(!playing)} again`
      : undefined;
  };

export const staysSilent: GestureCheck = (result) => {
  const { run } = result;
  const { pressedAt } = run;
  if (pressedAt === undefined) {
    return noPress;
  }
  const sound = findSound(run, pressedAt);
  return sound
    ? `sounded ${round(sound.at - pressedAt)} ms after the press`
    : undefined;
};

export const glidesAsUnpressed: GestureCheck = (result, reference) => {
  const { glide } = result;
  const unpressed = reference.glide;
  if (!glide) {
    return 'the spectrogram did not glide';
  }
  if (!unpressed) {
    return 'no glide without a press to compare';
  }
  const steps = Math.min(glide.path.length, unpressed.path.length) - 1;
  const off = glide.path
    .slice(0, Math.max(0, steps))
    .findIndex(
      (moved, index) =>
        Math.abs(moved - unpressed.path[index]) >
        glidePathShare * unpressed.length,
    );
  if (off >= 0) {
    const share = (glide.path[off] - unpressed.path[off]) / unpressed.length;
    return `${(off + 1) * glideStepMs} ms after the release the view was ${round(share * 100)} % of the glide off its way without a press`;
  }
  const share = glide.length / unpressed.length;
  return Math.abs(share - 1) <= glideLengthShare
    ? undefined
    : `glided ${Math.round(share * 100)} % as far as without a press`;
};

export const standsWhereGlideStops: GestureCheck = (result) => {
  const { run } = result;
  const { pressedAt, sampleRate } = run;
  if (pressedAt === undefined) {
    return noPress;
  }
  const end = readGlideEnd(run, pressedAt);
  if (!end) {
    return 'the glide did not end';
  }
  const after = run.frames.filter((frame) => frame.at >= end.letGo.at);
  const moved = after.find(
    (frame) =>
      Math.abs(frame.frameIndex - end.letGo.frameIndex) > sampleRate / 1000,
  );
  if (moved) {
    return `moved ${round((moved.frameIndex - end.letGo.frameIndex) / sampleRate)} s after the glide`;
  }
  return after.some((frame) => frame.playing)
    ? 'played after the glide'
    : undefined;
};

export const soundsWhereGlideStops: GestureCheck = (result) => {
  const { run } = result;
  const { pressedAt, sampleRate } = run;
  if (pressedAt === undefined) {
    return noPress;
  }
  const end = readGlideEnd(run, pressedAt);
  if (!end) {
    return 'the glide did not end';
  }
  const sound = findSound(run, pressedAt);
  if (!sound) {
    return 'nothing sounded';
  }
  const afterEnd = sound.at - end.lastHeld.at;
  if (afterEnd < 0) {
    return `sounded ${round(-afterEnd)} ms before the glide ended`;
  }
  if (afterEnd > glideEndSoundMs) {
    return `sounded ${round(afterEnd)} ms after the glide ended`;
  }
  const from = (sound.frameIndex - end.lastHeld.frameIndex) / sampleRate;
  return Math.abs(from) <= glideEndSoundSeconds
    ? undefined
    : `sounded from ${round(from * 1000)} ms of song past where the glide stopped`;
};

const compareFrames = (
  run: GestureRun,
  found: number,
  expected: number,
  tolerance: number,
) => {
  const seconds = (frames: number) => `${round(frames / run.sampleRate)} s`;
  return Math.abs(found - expected) <= tolerance
    ? undefined
    : `${seconds(found)} instead of ${seconds(expected)}`;
};

export const stands: GestureCheck = (result) => {
  const { run, movedFrames } = result;
  return compareFrames(run, movedFrames, 0, run.sampleRate / 1000);
};

export const movesByPicture =
  (share: number, tolerancePx: number): GestureCheck =>
  (result, reference) =>
    compareFrames(
      result.run,
      result.movedFrames,
      share * result.run.place.width * reference.framesPerPixel,
      tolerancePx * reference.framesPerPixel,
    );

export const movesBySong =
  (share: number, tolerancePx: number): GestureCheck =>
  (result) => {
    const { run } = result;
    return compareFrames(
      run,
      result.movedFrames,
      share * run.frameCount,
      (tolerancePx / run.place.width) * run.frameCount,
    );
  };

export const movesTo =
  (share: number): GestureCheck =>
  (result) => {
    const { run } = result;
    return compareFrames(
      run,
      result.shownFrame,
      share * run.frameCount,
      run.frameCount / run.place.width,
    );
  };

const arrowSlackSeconds = 0.15;

export const jumpsBy =
  (seconds: number): GestureCheck =>
  (result) => {
    const { run, frameAtPress } = result;
    if (run.seeks.length !== 1) {
      return `${run.seeks.length} seeks instead of one`;
    }
    return compareFrames(
      run,
      run.seeks[0].frameIndex - frameAtPress,
      seconds * run.sampleRate,
      arrowSlackSeconds * run.sampleRate,
    );
  };

const mostWordLeadSeconds = 0.3;
const noWordTouched = 'no word stood under the press';

export const seeksBeforeWord: GestureCheck = (result) => {
  const { seeks, words, sampleRate } = result.run;
  const sought = seeks.find((seek) => seek.origin === 'subtitle');
  if (!words) {
    return noWordTouched;
  }
  if (!sought) {
    return 'the tap on the word sought nothing';
  }
  const leadSeconds = (words.fromFrame - sought.frameIndex) / sampleRate;
  return leadSeconds > 0 && leadSeconds <= mostWordLeadSeconds
    ? undefined
    : `sought ${round(leadSeconds)} s before the word`;
};

const zoomTolerance = 0.15;

const compareZoom = (what: string, found: number, expected: number) =>
  Math.abs(found / expected - 1) <= zoomTolerance
    ? undefined
    : `${what} zoomed ${round(found)} times instead of ${round(expected)}`;

const getOctaves = (view: GestureView) =>
  Math.log2(view.maxFrequency / view.minFrequency);

export const zoomsPitch =
  (ratio: number): GestureCheck =>
  (result) => {
    const { before, after } = result.run;
    const found = getOctaves(before) / getOctaves(after);
    return compareZoom('the pitches', found, ratio);
  };

export const movesPitch: GestureCheck = (result) => {
  const { before, after } = result.run;
  return before.minFrequency === after.minFrequency
    ? 'the pitches did not move'
    : undefined;
};

export const returnsPitch: GestureCheck = (result) => {
  const { before, after } = result.run;
  return before.minFrequency === after.minFrequency
    ? undefined
    : 'the pitches did not come back';
};

export const getFramesPerPixel = (result: GestureResult) => {
  const { inputs } = result.run;
  const down = inputs.find((input) => input.type === 'pointerdown');
  const up = inputs.findLast((input) => input.type === 'pointerup');
  return result.movedFrames / ((up?.x ?? 0) - (down?.x ?? 0));
};

export const zoomsTime =
  (ratio: number): GestureCheck =>
  (result, reference) =>
    compareZoom(
      'time',
      reference.framesPerPixel / getFramesPerPixel(result),
      ratio,
    );

export const movesLine: GestureCheck = (result) => {
  const { before, after } = result.run;
  const moved = (after.lineX ?? 0) - (before.lineX ?? 0);
  return Math.abs(moved) > 1 ? undefined : 'the cursor line did not move';
};

export const keepsLine: GestureCheck = (result) => {
  const { before, after } = result.run;
  return before.lineX === after.lineX ? undefined : 'the cursor line moved';
};

export const setsLoopOverWords: GestureCheck = (result) => {
  const { words, after } = result.run;
  const { range } = after;
  if (!words) {
    return noWordTouched;
  }
  if (!range) {
    return 'no loop was set';
  }
  return range.fromFrame <= words.fromFrame && range.toFrame >= words.toFrame
    ? undefined
    : 'the loop does not hold the words';
};

export const setsNoLoop: GestureCheck = (result) =>
  result.run.after.range ? 'a loop was set' : undefined;

export const opensLoopAtStart: GestureCheck = (result) => {
  const { after, seeks } = result.run;
  const { range } = after;
  if (!range) {
    return 'no loop was opened';
  }
  return seeks.some((seek) => seek.frameIndex === range.fromFrame)
    ? undefined
    : "the song was not set to the loop's start";
};

export const staysInLoop: GestureCheck = (result) => {
  const { before, frames } = result.run;
  const { range } = before;
  if (!range) {
    return 'no loop is open';
  }
  const outside = frames.filter(
    (frame) =>
      frame.frameIndex < range.fromFrame || frame.frameIndex > range.toFrame,
  ).length;
  return outside === 0 ? undefined : `${outside} frames outside the loop`;
};

const leastLoopSeconds = 1;

export const keepsLeastLoop: GestureCheck = (result) => {
  const { after, sampleRate } = result.run;
  const { range } = after;
  const seconds = range ? (range.toFrame - range.fromFrame) / sampleRate : 0;
  return Math.abs(seconds - leastLoopSeconds) < 0.001
    ? undefined
    : `the loop is ${seconds.toFixed(3)} s long instead of ${leastLoopSeconds} s`;
};

const barSteps = 1000;
const tracksSlackPx = 1.5;

export const viewsFollow: GestureCheck = (result) => {
  const { bar, tracksPx } = result.off;
  if (bar > 1 / barSteps) {
    return `the progress bar was ${round(bar * barSteps)} thousandths of the song off`;
  }
  return tracksPx > tracksSlackPx
    ? `the tracks were ${round(tracksPx)} px off`
    : undefined;
};
