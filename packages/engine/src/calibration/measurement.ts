import { compileCapture } from '../audioSession/captureModule.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../audioSession/engineAudioSession.js';
import { clampRecordingLatencyFrameCount } from './limits.js';
import {
  microphoneCalibrationChannel,
  type RecordingLatencyCalibrationClickPeak,
  type RecordingLatencyCalibrationClickVerdict,
  type RecordingLatencyCalibrationDone,
  type RecordingLatencyCalibrationLevel,
  type RecordingLatencyCalibrationReady,
} from './protocol.cross.js';
import { recordingLatencyCalibrationClickCount } from './schedule.js';

const searchLeadSeconds = 0.05;
const bootTimeoutSeconds = 2;
const timeoutMarginSeconds = 0.85;

const modulePromises = new WeakMap<AudioContext, Promise<WebAssembly.Module>>();

const loadCalibration = async (
  context: AudioContext,
  workletUrl: string | URL,
): Promise<WebAssembly.Module> => {
  let promise = modulePromises.get(context);
  if (!promise) {
    promise = Promise.all([
      compileCapture(),
      context.audioWorklet.addModule(workletUrl),
    ])
      .then((loaded) => loaded[0])
      .catch((error: unknown) => {
        modulePromises.delete(context);
        throw error;
      });
    modulePromises.set(context, promise);
  }
  return promise;
};

type Waiting<Value> = {
  promise: Promise<Value>;
  resolve: (value: Value) => void;
  reject: (error: Error) => void;
};

const createWaiting = <Value>(): Waiting<Value> => {
  const waiting = Promise.withResolvers<Value>();
  return {
    promise: waiting.promise,
    resolve: waiting.resolve,
    reject: waiting.reject,
  };
};

export type CalibrationMeasurementListeners = {
  onLevel?: (message: RecordingLatencyCalibrationLevel) => void;
  onHeard?: (message: RecordingLatencyCalibrationClickPeak) => void;
  onClosed?: (message: RecordingLatencyCalibrationClickPeak) => void;
};

const listen = (
  node: AudioWorkletNode,
  port: ReturnType<typeof microphoneCalibrationChannel.outbound<MessagePort>>,
  listeners: CalibrationMeasurementListeners,
) => {
  const ready = createWaiting<RecordingLatencyCalibrationReady>();
  const done = createWaiting<RecordingLatencyCalibrationDone | undefined>();
  void ready.promise.catch(() => undefined);
  void done.promise.catch(() => undefined);
  let settled = false;
  const fail = (error: Error) => {
    settled = true;
    ready.reject(error);
    done.reject(error);
  };
  port.bindHandlers({
    ready: (message) => {
      ready.resolve(message);
    },
    level: (message) => {
      if (!settled) {
        listeners.onLevel?.(message);
      }
    },
    heard: (message) => {
      if (!settled) {
        listeners.onHeard?.(message);
      }
    },
    closed: (message) => {
      if (!settled) {
        listeners.onClosed?.(message);
      }
    },
    done: (message) => {
      settled = true;
      done.resolve(message);
    },
    failed: (message) => {
      fail(
        new Error(
          `The calibration failed on the audio thread: ${message.message}`,
        ),
      );
    },
  });
  node.onprocessorerror = (event) => {
    fail(
      new Error(`The calibration failed on the audio thread: ${event.message}`),
    );
  };
  const watch = <Value>(
    waiting: Waiting<Value>,
    seconds: number,
    onTimeout: () => void,
  ) => {
    const timeout = window.setTimeout(onTimeout, Math.round(seconds * 1000));
    void waiting.promise
      .finally(() => {
        window.clearTimeout(timeout);
      })
      .catch(() => undefined);
  };
  return {
    ready: async () => {
      watch(ready, bootTimeoutSeconds, () => {
        fail(new Error('The calibration did not boot on the audio thread'));
      });
      return ready.promise;
    },
    done: async (seconds: number) => {
      watch(done, seconds, () => {
        settled = true;
        done.resolve(undefined);
      });
      return done.promise;
    },
  };
};

export type CalibrationMeasurementOptions = CalibrationMeasurementListeners & {
  context: AudioContext;
  audioSession: EngineAudioSession;
  outputNode: AudioNode;
  playOutput: () => Promise<void>;
  workletUrl: string | URL;
  processorName: string;
  deviceId?: string;
  microphone?: EngineMicrophone;
};

export type CalibrationMeasurementResult = (
  | {
      kind: 'measured';
      latencyFrameCount: number;
      measuredLatencyFrameCounts: number[];
    }
  | { kind: 'noisy' }
  | { kind: 'quiet' }
  | { kind: 'unsteady' }
  | { kind: 'silent' }
) & { verdicts: RecordingLatencyCalibrationClickVerdict[] };

export const measureRecordingLatency = async (
  options: CalibrationMeasurementOptions,
): Promise<CalibrationMeasurementResult> => {
  const {
    context,
    audioSession,
    outputNode,
    playOutput,
    workletUrl,
    processorName,
    deviceId,
  } = options;
  let microphone: EngineMicrophone | undefined = undefined;
  let source: AudioNode | undefined = undefined;
  let calibrationNode: AudioWorkletNode | undefined = undefined;
  let port:
    | ReturnType<typeof microphoneCalibrationChannel.outbound<MessagePort>>
    | undefined = undefined;

  try {
    await playOutput();
    const captureModule = await loadCalibration(context, workletUrl);
    microphone =
      options.microphone ?? (await audioSession.openMicrophone({ deviceId }));

    const searchOffsetSeconds =
      microphone.exactRoundTripLatency === undefined
        ? 0
        : Math.max(0, microphone.exactRoundTripLatency - searchLeadSeconds);
    const searchOffsetFrameCount = Math.round(
      searchOffsetSeconds * context.sampleRate,
    );
    source = microphone.createSource();
    calibrationNode = new AudioWorkletNode(context, processorName, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    source.connect(calibrationNode);
    calibrationNode.connect(outputNode);

    port = microphoneCalibrationChannel.outbound(calibrationNode.port);
    const session = listen(calibrationNode, port, options);
    const booted = session.ready();
    port.methods.boot({ captureModule });
    const ready = await booted;
    if (ready.clickCount !== recordingLatencyCalibrationClickCount) {
      throw new Error(
        `The calibration plays ${ready.clickCount} clicks, the page shows ${recordingLatencyCalibrationClickCount}`,
      );
    }
    const finished = session.done(
      ready.seconds + timeoutMarginSeconds + searchOffsetSeconds,
    );
    port.methods.start({ searchOffsetFrameCount });

    const done = await finished;
    if (!done) {
      return { kind: 'silent', verdicts: [] };
    }
    const { outcome, verdicts } = done;
    if (outcome.kind !== 'measured') {
      return { kind: outcome.kind, verdicts };
    }
    return {
      kind: 'measured',
      verdicts,
      latencyFrameCount: clampRecordingLatencyFrameCount(
        outcome.latencyFrameCount,
        context.sampleRate,
      ),
      measuredLatencyFrameCounts: outcome.measuredLatencyFrameCounts,
    };
  } finally {
    port?.methods.release();
    source?.disconnect();
    calibrationNode?.disconnect();
    calibrationNode?.port.close();
    if (microphone && !options.microphone) {
      audioSession.closeMicrophone(microphone);
    }
  }
};
