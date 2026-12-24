import { createMessageChannel } from '@musetric/utils/cross/messageChannel';

export const recordingLatencyCalibrationClickVerdicts = [
  'clear',
  'faint',
  'stray',
  'missed',
] as const;

export const recordingLatencyCalibrationOutcomeKinds = [
  'measured',
  'quiet',
  'unsteady',
  'noisy',
  'silent',
] as const;

export type RecordingLatencyCalibrationOutcome =
  | {
      kind: 'measured';
      latencyFrameCount: number;
      measuredLatencyFrameCounts: number[];
    }
  | {
      kind: Exclude<
        (typeof recordingLatencyCalibrationOutcomeKinds)[number],
        'measured'
      >;
    };

export type RecordingLatencyCalibrationReady = {
  clickCount: number;
  seconds: number;
};

export type RecordingLatencyCalibrationStart = {
  searchOffsetFrameCount: number;
};

export type RecordingLatencyCalibrationLevel = {
  clickIndex: number;
  level: number;
  quiet?: number;
};

export type RecordingLatencyCalibrationPeak = {
  clickFrame: number;
  onsetFrame: number;
  peakValue: number;
  noiseValue: number;
};

export type RecordingLatencyCalibrationClickVerdict =
  (typeof recordingLatencyCalibrationClickVerdicts)[number];

export type RecordingLatencyCalibrationClickPeak = {
  clickIndex: number;
  peak: RecordingLatencyCalibrationPeak;
  verdict: RecordingLatencyCalibrationClickVerdict;
};

export type RecordingLatencyCalibrationDone = {
  verdicts: RecordingLatencyCalibrationClickVerdict[];
  outcome: RecordingLatencyCalibrationOutcome;
  roundTripFrameCount?: number;
};

export type RecordingLatencyCalibrationInboundMethods = {
  ready: (message: RecordingLatencyCalibrationReady) => void;
  level: (message: RecordingLatencyCalibrationLevel) => void;
  heard: (message: RecordingLatencyCalibrationClickPeak) => void;
  closed: (message: RecordingLatencyCalibrationClickPeak) => void;
  done: (message: RecordingLatencyCalibrationDone) => void;
  failed: (message: { message: string }) => void;
};

export type RecordingLatencyCalibrationOutboundMethods = {
  boot: (message: { captureModule: WebAssembly.Module }) => void;
  start: (message: RecordingLatencyCalibrationStart) => void;
  release: () => void;
};

export const microphoneCalibrationChannel = createMessageChannel<
  RecordingLatencyCalibrationInboundMethods,
  RecordingLatencyCalibrationOutboundMethods
>({
  inbound: {
    keys: ['ready', 'level', 'heard', 'closed', 'done', 'failed'],
  },
  outbound: {
    keys: ['boot', 'start', 'release'],
  },
});

export const microphoneCalibrationProcessorName =
  'microphone-calibration-processor';
