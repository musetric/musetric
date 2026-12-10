import { type NativePhone } from '../audioSession/engineAudioSession.js';
import { type MonitoringRefusal } from '../state.js';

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
};
