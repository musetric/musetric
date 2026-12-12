import { type NativePhone } from '../audioSession/engineAudioSession.js';
import { type MonitoringOutput, type MonitoringRefusal } from '../state.js';

export type MonitoringOpening =
  | { kind: 'heard'; deviceId: string; delayMs: number }
  | { kind: 'muted' | 'refused'; refusal: MonitoringRefusal };

export type MonitoringChange =
  | {
      type: 'monitoring';
      opening: number;
      delayMs?: number;
      muted?: MonitoringRefusal;
    }
  | { type: 'monitoringLost'; opening: number; reason: string };

export type MeasuredVoice = {
  loudnessDb: number;
  truePeakDb: number;
  sungSeconds: number;
  heardSeconds: number;
  lostFrames: number;
};

export type HeardVoiceLevel = {
  peak: number;
  rms: number;
  frames: number;
};

export type VoiceMeasure = {
  delayMs?: number;
  muted?: MonitoringRefusal;
  reopenings: number;
  silences: number;
  longestSilenceMs: number;
  input: HeardVoiceLevel;
  mixed: HeardVoiceLevel;
  lowestCeiling: number;
  limitedFrames: number;
  cutFrames: number;
  playedFrames: number;
  heldFrames: number;
  gaps: number;
  drops: number;
  droppedFrames: number;
  brokenFrames: number;
  longCalls: number;
};

export type MonitoringMeasure = {
  levels: () => Promise<VoiceMeasure>;
  simulateRoute: (output: MonitoringOutput | undefined) => Promise<void>;
  limitDelay: (mostMs: number | undefined) => Promise<void>;
  stallInput: (lagFrames: number) => Promise<void>;
  setLevel: (level: number) => Promise<void>;
};

export type MonitoringBridge = {
  openMonitoring: (
    deviceId: string | undefined,
    phone: NativePhone,
    opening: number,
    outputCorrectionFrames: number | undefined,
  ) => Promise<MonitoringOpening>;
  closeMonitoring: () => Promise<void>;
  setMonitorLevel: (level: number) => Promise<void>;
  setMonitorReverb: (level: number) => Promise<void>;
  startVoiceLoudness: () => Promise<void>;
  finishVoiceLoudness: () => Promise<MeasuredVoice>;
  listenMonitoring: (
    listener: (change: MonitoringChange) => void,
  ) => () => void;
  listenEngineOpened: (listener: () => void) => () => void;
  voiceMeasure?: MonitoringMeasure;
};
