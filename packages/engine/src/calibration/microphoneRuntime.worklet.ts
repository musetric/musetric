import {
  calibrationClickCount,
  CalibrationEventKind,
  calibrationEventLength,
  calibrationEvents,
  calibrationInput,
  calibrationNames,
  calibrationOutput,
  calibrationSeconds,
  closeCalibration,
  type InitOutput,
  openCalibration,
  processCalibration,
  startCalibration,
  startCalibrationRound,
} from '@musetric/dsp/capture';
import {
  type ClickRoundStart,
  type microphoneCalibrationChannel,
  type RecordingLatencyCalibrationClickVerdict,
  recordingLatencyCalibrationClickVerdicts,
  type RecordingLatencyCalibrationOutcome,
  recordingLatencyCalibrationOutcomeKinds,
  type RecordingLatencyCalibrationPeak,
  type RecordingLatencyCalibrationStart,
} from './protocol.cross.js';

const readNames = <Name extends string>(
  text: string,
  known: readonly Name[],
): Name[] =>
  text.split(',').map((name) => {
    const found = known.find((candidate) => candidate === name);
    if (!found) {
      throw new Error(`The calibration names an unknown ${name}`);
    }
    return found;
  });

const loadNames = () => {
  const [verdicts, outcomes] = String.fromCharCode(...calibrationNames()).split(
    ';',
  );
  return {
    verdicts: readNames(verdicts, recordingLatencyCalibrationClickVerdicts),
    outcomes: readNames(outcomes, recordingLatencyCalibrationOutcomeKinds),
  };
};

const readPeak = (
  words: Float64Array,
  at: number,
): RecordingLatencyCalibrationPeak => ({
  clickFrame: words[at],
  onsetFrame: words[at + 1],
  peakValue: words[at + 2],
  noiseValue: words[at + 3],
  tone: words[at + 4],
});

const viewChannel = (
  capture: InitOutput,
  pointer: number,
  frameCount: number,
  view: Float32Array,
): Float32Array =>
  view.buffer === capture.memory.buffer &&
  view.byteOffset === pointer &&
  view.length === frameCount
    ? view
    : new Float32Array(capture.memory.buffer, pointer, frameCount);

const known = (rawValue: number) =>
  Number.isNaN(rawValue) ? undefined : rawValue;

type ReadOutcome = {
  outcome: RecordingLatencyCalibrationOutcome;
  end: number;
};

export type MicrophoneCalibrationRuntime = {
  handleStart: (message: RecordingLatencyCalibrationStart, now: number) => void;
  startRound: (message: ClickRoundStart) => void;
  process: (
    inputs: (Float32Array[] | undefined)[],
    outputs: Float32Array[][],
    currentFrame: number,
  ) => void;
  release: () => void;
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
  const names = loadNames();
  const handle = openCalibration(sampleRate);
  let heap = new Float64Array(capture.memory.buffer);
  let input: Float32Array = new Float32Array(0);
  let output: Float32Array = new Float32Array(0);
  let started = false;
  let released = false;

  const release = () => {
    if (!released) {
      released = true;
      closeCalibration(handle);
    }
  };

  const readVerdict = (word: number): RecordingLatencyCalibrationClickVerdict =>
    names.verdicts[word];

  const readOutcome = (words: Float64Array, at: number): ReadOutcome => {
    const kind = names.outcomes[words[at]];
    if (kind !== 'measured') {
      return { outcome: { kind }, end: at + 1 };
    }
    const count = words[at + 2];
    return {
      outcome: {
        kind,
        latencyFrameCount: words[at + 1],
        measuredLatencyFrameCounts: Array.from(
          words.subarray(at + 3, at + 3 + count),
        ),
      },
      end: at + 3 + count,
    };
  };

  type ReadEvent = (words: Float64Array, at: number) => number;
  const readers: ReadEvent[] = [];
  readers[CalibrationEventKind.Level] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- the level meter, every 10 ms while calibrating
    port.methods.level({
      clickIndex: words[at + 1],
      level: words[at + 2],
      quiet: known(words[at + 3]),
    });
    return at + 4;
  };
  readers[CalibrationEventKind.Heard] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once per click, when it is heard
    port.methods.heard({
      clickIndex: words[at + 1],
      peak: readPeak(words, at + 2),
      verdict: readVerdict(words[at + 7]),
    });
    return at + 8;
  };
  readers[CalibrationEventKind.Closed] = (words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once per click, when its window closes
    port.methods.closed({
      clickIndex: words[at + 1],
      peak: readPeak(words, at + 2),
      verdict: readVerdict(words[at + 7]),
    });
    return at + 8;
  };
  readers[CalibrationEventKind.Done] = (words, at) => {
    const count = words[at + 1];
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the calibration ends
    const { outcome, end } = readOutcome(words, at + 2 + count);
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the calibration ends
    port.methods.done({
      verdicts: Array.from(words.subarray(at + 2, at + 2 + count), readVerdict),
      outcome,
      guessFrameCount: known(words[end]),
    });
    release();
    return end + 1;
  };
  readers[CalibrationEventKind.Failed] = (_words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the calibration fails
    port.methods.failed({
      message: 'The input of the calibration is not finite',
    });
    release();
    return at + 1;
  };
  readers[CalibrationEventKind.RoundBegan] = (_words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the two clicks begin
    port.methods.roundBegan();
    return at + 1;
  };
  readers[CalibrationEventKind.RoundOver] = (_words, at) => {
    // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the two clicks have sounded
    port.methods.roundOver();
    release();
    return at + 1;
  };

  const post = () => {
    const length = calibrationEventLength(handle);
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
  };

  port.methods.ready({
    clickCount: calibrationClickCount(),
    seconds: calibrationSeconds(),
  });

  return {
    handleStart: (message, now) => {
      started = true;
      startCalibration(handle, now, message.searchOffsetFrameCount);
    },
    startRound: (message) => {
      const { gapFrameCount, leadFrameCount, heard } = message;
      started = true;
      startCalibrationRound(handle, gapFrameCount, leadFrameCount, heard);
    },
    process: (inputs, outputs, currentFrame) => {
      for (let channel = 0; channel < outputs[0].length; channel += 1) {
        outputs[0][channel].fill(0);
      }
      if (!started || released) {
        return;
      }
      const frameCount = outputs[0][0].length;
      const firstChannel = inputs[0]?.[0];
      if (firstChannel) {
        const pointer = calibrationInput(handle, firstChannel.length);
        // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows or a quantum changes its length
        input = viewChannel(capture, pointer, firstChannel.length, input);
        input.set(firstChannel);
      }
      const outputPointer = calibrationOutput(handle, frameCount);
      processCalibration(handle, currentFrame, firstChannel !== undefined);
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the module's memory grows or a quantum changes its length
      output = viewChannel(capture, outputPointer, frameCount, output);
      for (let channel = 0; channel < outputs[0].length; channel += 1) {
        outputs[0][channel].set(output);
      }
      post();
    },
    release,
  };
};
