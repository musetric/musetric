import { type PortDispatch } from '@musetric/utils/cross/messagePort';
import { type EngineLatency, type EngineRange } from '../protocol.cross.js';
import { type playerChannel } from './protocol.cross.js';
import { recordingStreamChannel } from './recordingStream.cross.js';

export const chunkFrameCount = 256;
const renderQuantumFrameCount = 128;

const dispatchNow: PortDispatch = (handler, payload) => {
  handler(payload);
};

export type RecordingRuntimePort = ReturnType<
  typeof playerChannel.inbound<MessagePort>
>;

export type CreateRecordingRuntimeOptions = {
  port: RecordingRuntimePort;
  getPlaying: () => boolean;
  getFrameIndex: () => number;
  getInputLatencyFrameCount: () => number;
  getPendingOutputFrameCount: () => number;
  getTempoRatio: () => number;
  getLoop: () => EngineRange | undefined;
  applyLatency: (counts: EngineLatency) => void;
  countTakeFrames?: (frameCount: number) => void;
};

export type StartRecordingMessage = {
  frameIndex: number;
  revision: number;
  latencyFrameCount: number;
  inputLatencyFrameCount: number;
  notificationPort: MessagePort;
  pass?: boolean;
};

export type RecordingRuntime = {
  processInput: (inputs: (Float32Array[] | undefined)[]) => void;
  processDrain: (inputs: (Float32Array[] | undefined)[]) => void;
  start: (message: StartRecordingMessage) => void;
  drain: () => void;
  handleSeek: (frameIndex: number) => void;
  resetInputOffset: () => void;
  isActive: () => boolean;
};

export type RecordingStreamPort = ReturnType<
  typeof recordingStreamChannel.inboundSync<MessagePort>
>;

export const createRecordingRuntime = (
  options: CreateRecordingRuntimeOptions,
): RecordingRuntime => {
  const {
    port,
    getPlaying,
    getFrameIndex,
    getInputLatencyFrameCount,
    getPendingOutputFrameCount,
    getTempoRatio,
    getLoop,
    applyLatency,
  } = options;

  const chunkPool: Float32Array<ArrayBuffer>[] = [];
  const takeChunk = (): Float32Array<ArrayBuffer> =>
    chunkPool.pop() ?? new Float32Array(chunkFrameCount);
  let chunkSamples = takeChunk();
  let recordingOffset = 0;
  let runStartFrame = 0;
  let runWriteOffset = 0;
  let runChunkOffset = 0;
  let recordingSequence = 0;
  let recordingNotificationPort: RecordingStreamPort | undefined = undefined;
  let inputOffsetFrameIndex = 0;
  let inputSkipFrameCount = 0;
  let leadInFrameCount = 0;
  let pass = false;
  let passShift = 0;
  let passState: 'waiting' | 'writing' | 'ended' = 'waiting';
  let runEndOffset = Number.POSITIVE_INFINITY;
  let drainFrameCount: number | undefined = undefined;

  const resetInputOffset = () => {
    inputOffsetFrameIndex = 0;
    inputSkipFrameCount = getInputLatencyFrameCount();
  };

  const findPass = (nextFrameIndex: number) => {
    const loop = getLoop();
    if (!loop) {
      return undefined;
    }
    const length = loop.toFrame - loop.fromFrame;
    if (length <= 0) {
      return undefined;
    }
    let shift = 0;
    while (loop.fromFrame + shift < nextFrameIndex) {
      shift += length;
    }
    return {
      fromFrame: loop.fromFrame + shift,
      toFrame: loop.toFrame + shift,
      shift,
    };
  };

  const startRun = (nextFrameIndex: number) => {
    const pendingOutputFrameCount = getPendingOutputFrameCount();
    const tempoRatio = getTempoRatio();
    const target = pass ? findPass(nextFrameIndex) : undefined;
    const punchInFrameCount = target
      ? Math.max(0, Math.ceil((target.fromFrame - nextFrameIndex) / tempoRatio))
      : 0;
    leadInFrameCount = Math.ceil(pendingOutputFrameCount) + punchInFrameCount;
    runStartFrame = Math.round(
      nextFrameIndex +
        (leadInFrameCount - pendingOutputFrameCount) * tempoRatio,
    );
    runWriteOffset = 0;
    runChunkOffset = 0;
    passShift = target?.shift ?? 0;
    runEndOffset = target
      ? Math.max(0, Math.floor((target.toFrame - runStartFrame) / tempoRatio))
      : Number.POSITIVE_INFINITY;
  };

  const flushRecordingBuffer = (): number => {
    if (recordingOffset === 0) {
      return recordingSequence;
    }

    recordingSequence += 1;
    if (recordingNotificationPort) {
      recordingNotificationPort.methods.chunk({
        sequence: recordingSequence,
        startFrame: runStartFrame - passShift,
        offset: runChunkOffset,
        samples:
          recordingOffset === chunkFrameCount
            ? chunkSamples
            : chunkSamples.subarray(0, recordingOffset),
      });
      options.countTakeFrames?.(recordingOffset);
      chunkSamples = takeChunk();
    }
    recordingOffset = 0;
    runChunkOffset = runWriteOffset;
    return recordingSequence;
  };

  const endPass = (complete: boolean) => {
    if (!pass || passState === 'ended') {
      return;
    }
    passState = 'ended';
    flushRecordingBuffer();
    port.methods.recordingPassEnded({ complete });
  };

  const pushRecordingSample = (sample: number): void => {
    if (leadInFrameCount > 0) {
      leadInFrameCount -= 1;
      return;
    }
    if (passState === 'ended') {
      return;
    }
    if (runWriteOffset >= runEndOffset) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a pass ends
      endPass(true);
      return;
    }
    if (pass && passState === 'waiting') {
      passState = 'writing';
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when a pass starts
      port.methods.recordingPassStarted();
    }
    chunkSamples[recordingOffset] = Math.max(-1, Math.min(1, sample));
    recordingOffset += 1;
    runWriteOffset += 1;

    if (recordingOffset === chunkFrameCount) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- a capture chunk every 256 frames, in a buffer of the pool the worker gives back
      flushRecordingBuffer();
    }
  };

  const writeInput = (inputs: (Float32Array[] | undefined)[]): void => {
    const firstChannel = inputs[0]?.[0];
    const secondChannel = inputs[0]?.[1];
    if (!firstChannel) {
      return;
    }

    const skippedFrameCount = Math.min(
      firstChannel.length,
      Math.max(0, inputSkipFrameCount - inputOffsetFrameIndex),
    );
    inputOffsetFrameIndex += skippedFrameCount;

    for (
      let index = skippedFrameCount;
      index < firstChannel.length;
      index += 1
    ) {
      const left = firstChannel[index];
      const sample = secondChannel
        ? (left + (index < secondChannel.length ? secondChannel[index] : 0)) *
          0.5
        : left;
      pushRecordingSample(sample);
    }
  };

  const flush = (): void => {
    const sequence = flushRecordingBuffer() + 1;
    recordingSequence = sequence;
    recordingNotificationPort?.methods.flush({ sequence });
    recordingNotificationPort = undefined;
    recordingOffset = 0;
    inputOffsetFrameIndex = 0;
    pass = false;
    passShift = 0;
    runEndOffset = Number.POSITIVE_INFINITY;
    drainFrameCount = undefined;
    port.methods.recordingFlushed({
      sequence,
    });
  };

  const countDrain = (inputs: (Float32Array[] | undefined)[]): void => {
    if (drainFrameCount === undefined) {
      return;
    }
    drainFrameCount -= inputs[0]?.[0]?.length ?? renderQuantumFrameCount;
    if (drainFrameCount <= 0) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- once, when the drain after a take ends
      flush();
    }
  };

  return {
    processInput: (inputs) => {
      if (!recordingNotificationPort || !getPlaying()) {
        return;
      }
      writeInput(inputs);
      countDrain(inputs);
    },
    processDrain: (inputs) => {
      if (drainFrameCount === undefined) {
        return;
      }
      writeInput(inputs);
      countDrain(inputs);
    },
    start: (message) => {
      if (drainFrameCount !== undefined) {
        flush();
      }
      flushRecordingBuffer();
      recordingNotificationPort = recordingStreamChannel.inboundSync(
        message.notificationPort,
        dispatchNow,
      );
      recordingNotificationPort.bindHandlers({
        returnChunk: (returned) => {
          chunkPool.push(returned.samples);
        },
      });
      applyLatency(message);
      recordingOffset = 0;
      recordingSequence = 0;
      resetInputOffset();
      pass = message.pass === true;
      passState = 'waiting';
      startRun(getPlaying() ? getFrameIndex() : message.frameIndex);
    },
    drain: () => {
      if (!recordingNotificationPort) {
        flush();
        return;
      }
      drainFrameCount ??= getInputLatencyFrameCount();
      if (drainFrameCount <= 0) {
        flush();
      }
    },
    handleSeek: (frameIndex) => {
      if (drainFrameCount !== undefined) {
        flush();
        return;
      }
      if (pass) {
        endPass(false);
        return;
      }
      flushRecordingBuffer();
      resetInputOffset();
      startRun(frameIndex);
    },
    resetInputOffset,
    isActive: () => recordingNotificationPort !== undefined,
  };
};
