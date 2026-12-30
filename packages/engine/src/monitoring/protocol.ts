import { type AudioOutputKind } from '@musetric/audio/recording';
import { type NativePhone } from '../audioSession/engineAudioSession.js';
import { type MonitorReverb } from './reverb.js';
import { type MonitoringRefusal } from './voiceState.js';

export type VoiceRequest = {
  deviceId: string | undefined;
  phone: NativePhone;
  opening: number;
  outputCorrectionFrames: number | undefined;
  usbHeadphones: boolean;
};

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
  simulateRoute: (output: AudioOutputKind | undefined) => Promise<void>;
  limitDelay: (mostMs: number | undefined) => Promise<void>;
  stallInput: (lagFrames: number) => Promise<void>;
  setLevel: (level: number) => Promise<void>;
};

export type MonitoringBridge = {
  awaitsHeadphones: () => boolean;
  openMonitoring: (voice: VoiceRequest) => Promise<MonitoringOpening>;
  closeMonitoring: () => Promise<void>;
  setAppLeft: (left: boolean) => Promise<void>;
  setMonitorLevel: (level: number) => Promise<void>;
  setMonitorReverb: (reverb: MonitorReverb) => Promise<void>;
  listenMonitoring: (
    listener: (change: MonitoringChange) => void,
  ) => () => void;
  listenEngineOpened: (listener: () => void) => () => void;
  voiceMeasure?: MonitoringMeasure;
};
