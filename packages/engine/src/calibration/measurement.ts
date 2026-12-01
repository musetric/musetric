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
} from './protocol.cross.js';

const searchLeadSeconds = 0.05;
const calibrationTimeoutSeconds = 6.2;

const workletPromises = new WeakMap<AudioContext, Map<string, Promise<void>>>();

const loadWorklet = async (
  context: AudioContext,
  workletUrl: string | URL,
): Promise<void> => {
  const key = workletUrl.toString();
  const promises =
    workletPromises.get(context) ?? new Map<string, Promise<void>>();
  workletPromises.set(context, promises);
  let promise = promises.get(key);
  if (!promise) {
    promise = context.audioWorklet
      .addModule(workletUrl)
      .catch((error: unknown) => {
        promises.delete(key);
        throw error;
      });
    promises.set(key, promise);
  }
  return promise;
};

export type CalibrationMeasurementListeners = {
  onLevel?: (message: RecordingLatencyCalibrationLevel) => void;
  onHeard?: (message: RecordingLatencyCalibrationClickPeak) => void;
  onClosed?: (message: RecordingLatencyCalibrationClickPeak) => void;
};

const waitForResult = async (
  node: AudioWorkletNode,
  port: ReturnType<typeof microphoneCalibrationChannel.outbound<MessagePort>>,
  listeners: CalibrationMeasurementListeners,
  timeoutSeconds: number,
): Promise<RecordingLatencyCalibrationDone | undefined> =>
  new Promise<RecordingLatencyCalibrationDone | undefined>(
    (resolve, reject) => {
      let settled = false;
      const timeout = window.setTimeout(
        () => {
          if (settled) {
            return;
          }
          settled = true;
          resolve(undefined);
        },
        Math.round(timeoutSeconds * 1000),
      );

      port.bindHandlers({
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
          if (settled) {
            return;
          }
          settled = true;
          window.clearTimeout(timeout);
          resolve(message);
        },
      });
      node.onprocessorerror = (event) => {
        if (settled) {
          return;
        }
        settled = true;
        window.clearTimeout(timeout);
        reject(
          new Error(
            `The calibration failed on the audio thread: ${event.message}`,
          ),
        );
      };
    },
  );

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

  try {
    await playOutput();
    const [captureModule] = await Promise.all([
      compileCapture(),
      loadWorklet(context, workletUrl),
    ]);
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

    const port = microphoneCalibrationChannel.outbound(calibrationNode.port);
    const resultPromise = waitForResult(
      calibrationNode,
      port,
      options,
      calibrationTimeoutSeconds + searchOffsetSeconds,
    );
    port.methods.start({ searchOffsetFrameCount, captureModule });

    const done = await resultPromise;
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
        outcome.medianLatencyFrameCount,
        context.sampleRate,
      ),
      measuredLatencyFrameCounts: outcome.measuredLatencyFrameCounts,
    };
  } finally {
    source?.disconnect();
    calibrationNode?.disconnect();
    calibrationNode?.port.close();
    if (microphone && !options.microphone) {
      audioSession.closeMicrophone(microphone);
    }
  }
};
