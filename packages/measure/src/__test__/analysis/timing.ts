import { findClicks } from '../dsp/clicks.js';
import { getMedian, getSpread, type Spread } from '../dsp/stats.js';
import { type TimingRun } from '../runs.js';
import { takeFrameOnSong } from '../take.js';

const matchShare = 0.25;
const stopWindowMs = 10;
const silenceDb = -40;
const silenceHoldMs = 50;
const playingBeforeStopMs = 1000;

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

const findStopToSilence = (stop: NonNullable<TimingRun['stop']>) => {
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
  if (playing.length === 0) {
    return undefined;
  }
  const silence = getMedian(playing) * 10 ** (silenceDb / 20);
  const hold = Math.ceil(silenceHoldMs / stopWindowMs);
  const first = windows.findIndex(
    (window, index) =>
      window.epochMs >= stopEpochMs &&
      index + hold <= windows.length &&
      windows.slice(index, index + hold).every((held) => held.rms < silence),
  );
  return first < 0 ? undefined : windows[first].epochMs - stopEpochMs;
};

export type TimingResult = {
  tempo: number;
  heardClickCount: number;
  playhead: ClickErrors;
  renderToSoundMs: number;
  take?: ClickErrors;
  stopToSilenceMs?: number;
};

export const analyzeTiming = (run: TimingRun): TimingResult => {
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
  return {
    tempo: run.tempo,
    heardClickCount: heard.length,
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
    stopToSilenceMs: run.stop && findStopToSilence(run.stop),
  };
};
