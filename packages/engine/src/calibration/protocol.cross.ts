import { createMessageChannel } from '@musetric/utils/cross/messageChannel';

export type RecordingLatencyCalibrationPeak = {
  clickFrame: number;
  onsetFrame: number;
  peakValue: number;
  noiseValue: number;
};

export type RecordingLatencyCalibrationClickVerdict =
  'clear' | 'faint' | 'stray' | 'missed';

export type RecordingLatencyCalibrationOutcome =
  | {
      kind: 'measured';
      measuredLatencyFrameCounts: number[];
      medianLatencyFrameCount: number;
    }
  | { kind: 'noisy' }
  | { kind: 'quiet' }
  | { kind: 'unsteady' }
  | { kind: 'silent' };

export type RecordingLatencyCalibrationStart = {
  searchOffsetFrameCount: number;
};

export type RecordingLatencyCalibrationLevel = {
  clickIndex: number;
  level: number;
  quiet: number;
};

export type RecordingLatencyCalibrationClickPeak = {
  clickIndex: number;
  peak: RecordingLatencyCalibrationPeak;
  verdict: RecordingLatencyCalibrationClickVerdict;
};

export type RecordingLatencyCalibrationDone = {
  peaks: RecordingLatencyCalibrationPeak[];
  verdicts: RecordingLatencyCalibrationClickVerdict[];
  outcome: RecordingLatencyCalibrationOutcome;
};

export type RecordingLatencyCalibrationInboundMethods = {
  level: (message: RecordingLatencyCalibrationLevel) => void;
  heard: (message: RecordingLatencyCalibrationClickPeak) => void;
  closed: (message: RecordingLatencyCalibrationClickPeak) => void;
  done: (message: RecordingLatencyCalibrationDone) => void;
};

export type RecordingLatencyCalibrationOutboundMethods = {
  start: (
    message: RecordingLatencyCalibrationStart & {
      captureModule: WebAssembly.Module;
    },
  ) => void;
};

export const microphoneCalibrationChannel = createMessageChannel<
  RecordingLatencyCalibrationInboundMethods,
  RecordingLatencyCalibrationOutboundMethods
>({
  inbound: {
    keys: ['level', 'heard', 'closed', 'done'],
  },
  outbound: {
    keys: ['start'],
  },
});

export const microphoneCalibrationProcessorName =
  'microphone-calibration-processor';
