import { type AudioOutputKind } from '@musetric/audio/recording';

export type MonitoringRefusal =
  | { kind: 'output'; output: AudioOutputKind }
  | { kind: 'unknownOutput' }
  | { kind: 'late'; delayMs: number; mostMs: number }
  | { kind: 'untimed' }
  | { kind: 'feedback'; couplingDb: number; mostLevel: number }
  | { kind: 'noise'; mostLevel: number }
  | { kind: 'take' }
  | { kind: 'left' }
  | { kind: 'failed'; reason: string };

export type MonitoringUnavailable = 'needsApp' | 'notOnComputer';

export type MonitoringState =
  | { status: 'unavailable'; reason: MonitoringUnavailable }
  | { status: 'off' | 'opening' | 'lost' }
  | { status: 'heard'; delayMs: number }
  | { status: 'muted' | 'refused'; refusal: MonitoringRefusal };

type VoiceState = { monitoring: MonitoringState };

export const isMonitoring = (state: VoiceState): boolean =>
  state.monitoring.status === 'opening' ||
  state.monitoring.status === 'heard' ||
  state.monitoring.status === 'muted';

const unheardRoutes: readonly MonitoringRefusal['kind'][] = [
  'output',
  'unknownOutput',
  'late',
  'untimed',
];

export const canHearVoice = (state: VoiceState): boolean => {
  const { monitoring } = state;
  if (monitoring.status === 'muted' || monitoring.status === 'refused') {
    return !unheardRoutes.includes(monitoring.refusal.kind);
  }
  return monitoring.status !== 'unavailable';
};
