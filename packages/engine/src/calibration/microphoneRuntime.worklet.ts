import {
  calibrationEvents,
  calibrationInput,
  calibrationOutput,
  closeCalibration,
  type InitOutput,
  openCalibration,
  processCalibration,
  startCalibration,
  takeCalibrationEvents,
} from '@musetric/dsp/capture';
import {
  type microphoneCalibrationChannel,
  type RecordingLatencyCalibrationClickVerdict,
  type RecordingLatencyCalibrationOutcome,
  type RecordingLatencyCalibrationPeak,
  type RecordingLatencyCalibrationStart,
} from './protocol.cross.js';

const level = 1;
const heard = 2;
const closed = 3;
const done = 4;

const verdicts: RecordingLatencyCalibrationClickVerdict[] = [
  'clear',
  'faint',
  'stray',
  'missed',
];

const outcomes = ['measured', 'quiet', 'unsteady', 'noisy', 'silent'] as const;

const readPeak = (
  words: Float64Array,
  at: number,
): RecordingLatencyCalibrationPeak => ({
  clickFrame: words[at],
  onsetFrame: words[at + 1],
  peakValue: words[at + 2],
  noiseValue: words[at + 3],
});

const readOutcome = (
  words: Float64Array,
  at: number,
): RecordingLatencyCalibrationOutcome => {
  const kind = outcomes[words[at]];
  if (kind !== 'measured') {
    return { kind };
  }
  return {
    kind,
    measuredLatencyFrameCounts: Array.from(
      words.subarray(at + 3, at + 3 + words[at + 2]),
    ),
    medianLatencyFrameCount: words[at + 1],
  };
};

const createChannelView = (
  buffer: ArrayBuffer,
  pointer: number,
  frameCount: number,
  view: Float32Array,
) =>
  view.buffer === buffer &&
  view.byteOffset === pointer &&
  view.length === frameCount
    ? view
    : new Float32Array(buffer, pointer, frameCount);

export type MicrophoneCalibrationRuntime = {
  handleStart: (message: RecordingLatencyCalibrationStart, now: number) => void;
  process: (
    inputs: (Float32Array[] | undefined)[],
    outputs: Float32Array[][],
    currentFrame: number,
  ) => void;
};

export type CreateMicrophoneCalibrationRuntimeOptions = {
  port: ReturnType<typeof microphoneCalibrationChannel.inbound<MessagePort>>;
  capture: InitOutput;
  sampleRate: number;
};

export const createMicrophoneCalibrationRuntime = (
  options: CreateMicrophoneCalibrationRuntimeOptions,
): MicrophoneCalibrationRuntime => {
  const { port, capture, sampleRate } = options;
  const handle = openCalibration();
  let heap = new Float64Array(capture.memory.buffer);
  let input: Float32Array = new Float32Array(0);
  let output: Float32Array = new Float32Array(0);
  let started = false;
  let finished = false;

  type ReadEvent = (words: Float64Array, at: number) => number;
  const readers: ReadEvent[] = [];
  readers[level] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- the level meter, every 10 ms while calibrating
    port.methods.level({
      clickIndex: words[at + 1],
      level: words[at + 2],
      quiet: words[at + 3],
    });
    return at + 4;
  };
  readers[heard] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once per click, when it is heard
    port.methods.heard({
      clickIndex: words[at + 1],
      peak: readPeak(words, at + 2),
      verdict: verdicts[words[at + 6]],
    });
    return at + 7;
  };
  readers[closed] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once per click, when its window closes
    port.methods.closed({
      clickIndex: words[at + 1],
      peak: readPeak(words, at + 2),
      verdict: verdicts[words[at + 6]],
    });
    return at + 7;
  };
  readers[done] = (words, at) => {
    const count = words[at + 1];
    const verdictsAt = at + 2 + count * 4;
    const outcomeAt = verdictsAt + count;
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the calibration ends
    port.methods.done({
      peaks: Array.from({ length: count }, (_, index) =>
        readPeak(words, at + 2 + index * 4),
      ),
      verdicts: Array.from(
        words.subarray(verdictsAt, outcomeAt),
        (word) => verdicts[word],
      ),
      outcome: readOutcome(words, outcomeAt),
    });
    finished = true;
    return outcomeAt + 3 + words[outcomeAt + 2];
  };

  const post = () => {
    const length = takeCalibrationEvents(handle);
    if (heap.buffer !== capture.memory.buffer) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows
      heap = new Float64Array(capture.memory.buffer);
    }
    let at = calibrationEvents(handle) / Float64Array.BYTES_PER_ELEMENT;
    const end = at + length;
    while (at < end) {
      const read = readers.at(heap[at]);
      if (!read) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- never, an event the shell does not know stops the calibration
        throw new Error(`The calibration posted an unknown event ${heap[at]}`);
      }
      at = read(heap, at);
    }
    if (finished) {
      closeCalibration(handle);
    }
  };

  return {
    handleStart: (message, now) => {
      started = true;
      finished = false;
      startCalibration(handle, now, sampleRate, message.searchOffsetFrameCount);
    },
    process: (inputs, outputs, currentFrame) => {
      for (let channel = 0; channel < outputs[0].length; channel += 1) {
        outputs[0][channel].fill(0);
      }
      if (!started || finished) {
        return;
      }
      const frameCount = outputs[0][0].length;
      calibrationOutput(handle, frameCount);
      const firstChannel = inputs[0]?.[0];
      if (firstChannel) {
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows or a quantum changes its length
        input = createChannelView(
          capture.memory.buffer,
          calibrationInput(handle, firstChannel.length),
          firstChannel.length,
          input,
        );
        input.set(firstChannel);
      }
      processCalibration(handle, currentFrame, firstChannel !== undefined);
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows or a quantum changes its length
      output = createChannelView(
        capture.memory.buffer,
        calibrationOutput(handle, frameCount),
        frameCount,
        output,
      );
      for (let channel = 0; channel < outputs[0].length; channel += 1) {
        outputs[0][channel].set(output);
      }
      post();
    },
  };
};
