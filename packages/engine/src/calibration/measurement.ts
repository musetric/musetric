import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import { type CalibrationAudio, type CalibrationHandlers } from './audio.js';
import { clampRecordingLatencyFrameCount } from './limits.js';
import {
  type RecordingLatencyCalibrationClickPeak,
  type RecordingLatencyCalibrationClickVerdict,
  type RecordingLatencyCalibrationDone,
  type RecordingLatencyCalibrationLevel,
} from './protocol.cross.js';
import { recordingLatencyCalibrationClickCount } from './schedule.js';

const searchLeadSeconds = 0.05;
const timeoutMarginSeconds = 0.85;

export type CalibrationMeasurementListeners = {
  onLevel: (message: RecordingLatencyCalibrationLevel) => void;
  onHeard: (message: RecordingLatencyCalibrationClickPeak) => void;
  onClosed: (message: RecordingLatencyCalibrationClickPeak) => void;
};

const listen = (listeners: CalibrationMeasurementListeners) => {
  const done = Promise.withResolvers<RecordingLatencyCalibrationDone>();
  void done.promise.catch(() => undefined);
  let settled = false;
  const whileRunning =
    <Message>(handle: (message: Message) => void) =>
    (message: Message) => {
      if (!settled) {
        handle(message);
      }
    };
  const handlers: CalibrationHandlers = {
    level: whileRunning(listeners.onLevel),
    heard: whileRunning(listeners.onHeard),
    closed: whileRunning(listeners.onClosed),
    done: whileRunning(done.resolve),
    failed: (failure) => {
      done.reject(
        new Error(
          `The calibration failed on the audio thread: ${failure.message}`,
        ),
      );
    },
  };
  return {
    handlers,
    done: async (seconds: number, stop: Promise<void>) => {
      try {
        return await Promise.race([
          waitWithTimeout(done.promise, Math.round(seconds * 1000)),
          stop.then(() => 'stopped' as const),
        ]);
      } finally {
        settled = true;
      }
    },
  };
};

export type CalibrationMeasurementOptions = CalibrationMeasurementListeners & {
  audio: CalibrationAudio;
  sampleRate: number;
  microphone: EngineMicrophone;
  stop: Promise<void>;
};

export type CalibrationMeasurementResult = (
  | {
      kind: 'measured';
      latencyFrameCount: number;
      measuredLatencyFrameCounts: number[];
      roundTripFrameCount?: number;
    }
  | { kind: 'noisy' }
  | { kind: 'quiet' }
  | { kind: 'unsteady' }
  | { kind: 'silent' }
  | { kind: 'lagGrew' }
  | { kind: 'stopped' }
) & { verdicts: RecordingLatencyCalibrationClickVerdict[] };

export const measureRecordingLatency = async (
  options: CalibrationMeasurementOptions,
): Promise<CalibrationMeasurementResult> => {
  const { audio, sampleRate, microphone, stop } = options;
  const roundTripLatency = microphone.exactRoundTripLatency;
  const searchedRoundTripFrameCount =
    roundTripLatency === undefined
      ? undefined
      : Math.round(roundTripLatency * sampleRate);
  const searchOffsetSeconds =
    roundTripLatency === undefined
      ? 0
      : Math.max(0, roundTripLatency - searchLeadSeconds);
  const session = listen(options);
  const running = await audio.start({
    microphone,
    searchOffsetFrameCount: Math.round(searchOffsetSeconds * sampleRate),
    handlers: session.handlers,
  });
  try {
    const { clickCount, seconds } = running.plan;
    if (clickCount !== recordingLatencyCalibrationClickCount) {
      throw new Error(
        `The calibration plays ${clickCount} clicks, the page shows ${recordingLatencyCalibrationClickCount}`,
      );
    }
    const done = await session.done(
      seconds + timeoutMarginSeconds + searchOffsetSeconds,
      stop,
    );
    if (done === 'stopped') {
      return { kind: 'stopped', verdicts: [] };
    }
    if (!done) {
      return { kind: 'silent', verdicts: [] };
    }
    const { outcome, verdicts } = done;
    const roundTripFrameCount =
      done.roundTripFrameCount === undefined
        ? searchedRoundTripFrameCount
        : Math.round(done.roundTripFrameCount);
    if (outcome.kind !== 'measured') {
      const lagGrew =
        roundTripFrameCount !== undefined &&
        searchedRoundTripFrameCount !== undefined &&
        roundTripFrameCount > searchedRoundTripFrameCount;
      return { kind: lagGrew ? 'lagGrew' : outcome.kind, verdicts };
    }
    return {
      kind: 'measured',
      verdicts,
      latencyFrameCount: clampRecordingLatencyFrameCount(
        outcome.latencyFrameCount,
        sampleRate,
      ),
      measuredLatencyFrameCounts: outcome.measuredLatencyFrameCounts,
      roundTripFrameCount,
    };
  } finally {
    running.release();
  }
};
