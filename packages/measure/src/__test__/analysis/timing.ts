import { findClicks } from '../dsp/clicks.js';
import { getMedian, getSpread, type Spread } from '../dsp/stats.js';
import { type TimingRun } from '../runs.js';
import { takeFrameOnSong, type TakeSource } from '../take.js';

const matchShare = 0.25;
const stopWindowMs = 10;
const silenceAboveFloorDb = 3;
const silenceHoldMs = 50;
const playingBeforeStopMs = 1000;
const floorMs = 300;
const floorBelowPlayingDb = 10;
const tailMs = 700;

export type ClickErrors = Spread & {
  errors: number[];
};

const getClickErrors = (errors: number[]): ClickErrors => ({
  ...getSpread(errors),
  errors,
});

const findLastAtOrBefore = <Item>(
  items: readonly Item[],
  value: number,
  read: (item: Item) => number,
) => {
  let low = 0;
  let high = items.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (read(items[middle]) <= value) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  return found;
};

const getCaptureEpoch = (captured: TimingRun['captured'], index: number) => {
  const chunk = findLastAtOrBefore(captured.chunks, index, (item) => item[0]);
  const [offset, epochMs] = captured.chunks[Math.max(0, chunk)];
  return epochMs + ((index - offset) / captured.sampleRate) * 1000;
};

const getShownFrame = (playhead: TimingRun['playhead'], epochMs: number) => {
  const index = findLastAtOrBefore(playhead, epochMs, (item) => item[0]);
  if (index < 0 || !playhead[index][2]) {
    return undefined;
  }
  const [time, frame] = playhead[index];
  const next = playhead.at(index + 1);
  if (!next?.[2]) {
    return frame;
  }
  return frame + ((next[1] - frame) * (epochMs - time)) / (next[0] - time);
};

const findNearestBeat = (beatFrames: readonly number[], frame: number) => {
  const index = findLastAtOrBefore(beatFrames, frame, (beat) => beat);
  const before = beatFrames.at(Math.max(0, index)) ?? frame;
  const after = beatFrames.at(index + 1) ?? before;
  return Math.abs(after - frame) < Math.abs(frame - before) ? after : before;
};

const getBeatSpacing = (beatFrames: readonly number[]) =>
  getMedian(beatFrames.slice(1).map((beat, index) => beat - beatFrames[index]));

const matchBeats = (
  frames: readonly number[],
  beatFrames: readonly number[],
  framesPerMs: number,
) => {
  const tolerance = (matchShare * getBeatSpacing(beatFrames)) / framesPerMs;
  return frames
    .map((frame) => (frame - findNearestBeat(beatFrames, frame)) / framesPerMs)
    .filter((error) => Math.abs(error) < tolerance);
};

type StopToSilence =
  | { ms: number; floorBelowDb: number }
  | {
      unmeasured: string;
      reason:
        'no-playing-capture' | 'short-tail' | 'level-unresolved' | 'no-silence';
    };

const findStopToSilence = (
  stop: NonNullable<TimingRun['stop']>,
): StopToSilence => {
  const { captured, stopEpochMs } = stop;
  const { samples } = captured;
  const length = Math.round((captured.sampleRate * stopWindowMs) / 1000);
  const windows: { epochMs: number; rms: number }[] = [];
  for (let start = 0; start + length <= samples.length; start += length) {
    let sum = 0;
    for (let index = start; index < start + length; index += 1) {
      sum += samples[index] * samples[index];
    }
    windows.push({
      epochMs: getCaptureEpoch(captured, start),
      rms: Math.sqrt(sum / length),
    });
  }
  const playing = windows
    .filter(
      (window) =>
        window.epochMs >= stopEpochMs - playingBeforeStopMs &&
        window.epochMs < stopEpochMs,
    )
    .map((window) => window.rms);
  const tail = windows.filter((window) => window.epochMs >= stopEpochMs);
  if (playing.length === 0) {
    return {
      unmeasured: 'nothing captured before Stop',
      reason: 'no-playing-capture',
    };
  }
  if (tail.length * stopWindowMs < tailMs) {
    return {
      unmeasured: `a tail of ${tail.length * stopWindowMs} ms after Stop, under ${tailMs} ms`,
      reason: 'short-tail',
    };
  }
  const floor = getMedian(
    tail.slice(-Math.round(floorMs / stopWindowMs)).map((window) => window.rms),
  );
  const floorBelowDb = 20 * Math.log10(getMedian(playing) / floor);
  if (Number.isNaN(floorBelowDb) || floorBelowDb < floorBelowPlayingDb) {
    return {
      unmeasured: `the floor ${floorBelowDb.toFixed(1)} dB below playing, under ${floorBelowPlayingDb} dB`,
      reason: 'level-unresolved',
    };
  }
  const silence = floor * 10 ** (silenceAboveFloorDb / 20);
  const hold = Math.ceil(silenceHoldMs / stopWindowMs);
  const first = tail.findIndex(
    (_window, index) =>
      index + hold <= tail.length &&
      tail.slice(index, index + hold).every((held) => held.rms <= silence),
  );
  return first < 0
    ? {
        unmeasured: `never within ${silenceAboveFloorDb} dB of the floor`,
        reason: 'no-silence',
      }
    : { ms: tail[first].epochMs - stopEpochMs, floorBelowDb };
};

type TakeEnd =
  | {
      againstCursorMs: number;
      cursorAfterStopMs: number;
      takeAfterStopMs: number;
    }
  | { unmeasured: string };

const findTakeEnd = (
  take: NonNullable<TimingRun['take']>,
  framesPerMs: number,
): TakeEnd => {
  const { endFrame, cursorAtStop } = take;
  if (cursorAtStop === undefined) {
    return { unmeasured: 'the run kept no cursor at Stop' };
  }
  if (endFrame === undefined) {
    return { unmeasured: 'the take has no pieces' };
  }
  return {
    againstCursorMs: (endFrame - cursorAtStop.restFrame) / framesPerMs,
    cursorAfterStopMs:
      (cursorAtStop.restFrame - cursorAtStop.frame) / framesPerMs,
    takeAfterStopMs: (endFrame - cursorAtStop.frame) / framesPerMs,
  };
};

export type TimingResult = {
  tempo: number;
  heardClickCount: number;
  unheard?: string;
  over?: boolean;
  playhead: ClickErrors;
  renderToSoundMs: number;
  take?: ClickErrors;
  fresh?: ClickErrors;
  freshDetector?: NonNullable<TimingRun['fresh']>['detector'];
  freshUnavailable?: NonNullable<TimingRun['freshUnavailable']>;
  takeSource?: TakeSource;
  takeEnd?: TakeEnd;
  stopToSilence?: StopToSilence;
};

export const analyzeTiming = (run: TimingRun): TimingResult => {
  if (
    run.fresh &&
    (run.fresh.sampleRate !== run.sampleRate ||
      Math.abs(run.fresh.tempo - run.tempo) > 1e-6)
  ) {
    throw new Error('The fresh take coordinates do not match the run');
  }
  const heard = findClicks(run.captured.samples, run.captured.sampleRate).map(
    (index) => getCaptureEpoch(run.captured, index),
  );
  const shown = heard.flatMap((epochMs) => {
    const frame = getShownFrame(run.playhead, epochMs);
    return frame === undefined ? [] : [frame];
  });
  const heardFramesPerMs = (run.sampleRate * run.tempo) / 1000;
  const playhead = getClickErrors(
    matchBeats(shown, run.beatFrames, heardFramesPerMs),
  );
  const latency = run.latencyDuring ?? run.latency;
  const outputMs = (latency.outputFrameCount / latency.sampleRate) * 1000;
  const take = run.take && {
    firstFrame: run.take.firstFrame,
    samples: run.take.samples,
    tempo: run.tempo,
  };
  const { fresh } = run;
  return {
    tempo: run.tempo,
    heardClickCount: heard.length,
    unheard: run.unheard,
    over: run.over,
    playhead,
    renderToSoundMs: outputMs + playhead.median,
    take:
      take &&
      getClickErrors(
        matchBeats(
          findClicks(take.samples, run.sampleRate).map((index) =>
            takeFrameOnSong(take, index),
          ),
          run.beatFrames,
          heardFramesPerMs,
        ),
      ),
    takeSource: run.take && (run.take.source ?? 'unknown'),
    fresh:
      fresh && !run.over
        ? getClickErrors(
            matchBeats(
              fresh.clicks.map(
                (index) => fresh.firstFrame + index * fresh.tempo,
              ),
              run.beatFrames,
              heardFramesPerMs,
            ),
          )
        : undefined,
    freshDetector: run.fresh?.detector,
    freshUnavailable: run.freshUnavailable,
    takeEnd: run.take && findTakeEnd(run.take, heardFramesPerMs),
    stopToSilence: run.stop && findStopToSilence(run.stop),
  };
};
