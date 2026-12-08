import { type MonitoringRefusal } from '../state.js';

export type MonitoringOpening =
  | { kind: 'heard'; deviceId: string; delayMs: number }
  | { kind: 'refused'; refusal: MonitoringRefusal };

export type MonitoringChange =
  | { type: 'monitoring'; delayMs?: number; muted?: MonitoringRefusal }
  | { type: 'monitoringLost'; reason: string };

export type MonitoringBridge = {
  openMonitoring: (deviceId: string | undefined) => Promise<MonitoringOpening>;
  closeMonitoring: () => Promise<void>;
  setMonitorLevel: (level: number) => Promise<void>;
  setMonitorReverb: (level: number) => Promise<void>;
  listenMonitoring: (
    listener: (change: MonitoringChange) => void,
  ) => () => void;
};
