import { type InitOutput } from '@musetric/dsp/capture';
import { type TimedMicrophoneChunk } from './protocol.cross.js';
import { createSampleRing } from './sampleRing.cross.js';

const anchorCount = 15;
const steerSeconds = 4;
const maxCorrection = 0.002;
const resyncSeconds = 0.005;
const waitingSeconds = 2;

const median = (values: readonly number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
};

type Stretch = {
  step: number;
  shift: number;
  from: number;
};

const timeOf = (stretch: Stretch, frame: number) =>
  stretch.shift + frame / stretch.step;

const beginningOf = (stretch: Stretch) => timeOf(stretch, stretch.from);

export type TimedMicrophoneRuntime = {
  push: (chunk: TimedMicrophoneChunk) => void;
  process: (output: Float32Array, currentFrame: number) => void;
};

type WaitingChunk = {
  stretch: Stretch;
  time: number;
  chunk: TimedMicrophoneChunk;
};

export const createTimedMicrophoneRuntime = (
  capture: InitOutput,
  sampleRate: number,
  onReady: () => void,
): TimedMicrophoneRuntime => {
  const ring = createSampleRing(capture);
  const resyncFrames = resyncSeconds * sampleRate;
  const steerFrames = steerSeconds * sampleRate;
  const waitingFrames = waitingSeconds * sampleRate;
  const starts: number[] = [];
  const waiting: WaitingChunk[] = [];
  const silence = new Float32Array(1);
  let start: number | undefined = undefined;
  let captured: Stretch = { step: 1, shift: 0, from: 0 };
  let capturedEnd = 0;
  let played = captured;
  let position: number | undefined = undefined;
  let firstFrame: number | undefined = undefined;
  let ready = false;

  const steer = (target: number) => {
    const { step } = played;
    const error = target - (position ?? target);
    if (
      position === undefined ||
      starts.length < anchorCount ||
      Math.abs(error) > resyncFrames * step
    ) {
      position = target;
      return step;
    }
    const correction = error / (steerFrames * step);
    return (
      step * (1 + Math.max(-maxCorrection, Math.min(maxCorrection, correction)))
    );
  };

  const play = (stretch: Stretch) => {
    played = stretch;
    ring.setStep(stretch.step);
  };

  const fadeOut = (stretch: Stretch, time: number) => {
    ring.write(Math.round((time - stretch.shift) * stretch.step), silence);
  };

  const playNext = () => {
    const [{ stretch }] = waiting;
    const count = waiting.findIndex((next) => next.stretch !== stretch);
    ring.clear();
    position = undefined;
    play(stretch);
    ring.write(stretch.from, silence);
    for (const { chunk } of waiting.splice(
      0,
      count < 0 ? waiting.length : count,
    )) {
      ring.write(chunk.frame, chunk.samples);
    }
    if (waiting.length > 0) {
      fadeOut(stretch, beginningOf(waiting[0].stretch));
    }
  };

  const followRate = (step: number, frame: number) => {
    if (start === undefined) {
      captured = { step, shift: 0, from: 0 };
      play(captured);
    } else if (step !== captured.step) {
      const shift = timeOf(captured, capturedEnd) - capturedEnd / step;
      const next = { step, shift, from: Math.round((capturedEnd + frame) / 2) };
      if (captured === played) {
        fadeOut(played, beginningOf(next));
      }
      captured = next;
    }
  };

  const wait = (chunk: TimedMicrophoneChunk) => {
    const time = timeOf(captured, chunk.frame);
    waiting.push({ stretch: captured, time, chunk });
    while (waiting[0].time < time - waitingFrames) {
      waiting.shift();
    }
  };

  return {
    push: (chunk) => {
      const { frame, at, samples } = chunk;
      followRate(chunk.sampleRate / sampleRate, frame);
      capturedEnd = Math.max(capturedEnd, frame + samples.length);
      starts.push(at - timeOf(captured, frame));
      if (starts.length > anchorCount) {
        starts.shift();
      }
      start = median(starts);
      firstFrame ??= frame;
      if (captured === played) {
        ring.write(frame, samples);
      } else {
        wait(chunk);
      }
    },
    process: (output, currentFrame) => {
      if (start === undefined) {
        output.fill(0);
        return;
      }
      const end = currentFrame - start + output.length;
      while (waiting.length > 0 && beginningOf(waiting[0].stretch) < end) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- once per change of the microphone's rate, when playback reaches it
        playNext();
      }
      const ratio = steer((currentFrame - start - played.shift) * played.step);
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- the ring makes its output view again only when the capture's memory grows or a quantum changes its length
      position = ring.render(output, position ?? 0, ratio);
      if (!ready && firstFrame !== undefined && position >= firstFrame) {
        ready = true;
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when playback reaches the first captured frame
        onReady();
      }
    },
  };
};
