import {
  classifyAudioInputDevice,
  resolveAudioInputDevice,
} from '@musetric/audio/recording';
import {
  type EngineState,
  type MonitoringRefusal,
  type MonitoringState,
} from '@musetric/engine';

const noticedDelayMs = 30;

type OwnVoiceAdviceState = Pick<
  EngineState,
  'audioDevices' | 'microphoneAccess' | 'microphoneDeviceId' | 'monitoring'
>;

const isMicrophoneSlow = (state: OwnVoiceAdviceState) => {
  if (state.microphoneAccess.status !== 'allowed') {
    return false;
  }
  const input = resolveAudioInputDevice(state.audioDevices, {
    explicitDeviceId: state.microphoneDeviceId,
  });
  return input !== undefined && classifyAudioInputDevice(input) === 'bluetooth';
};

const getRefusal = (
  monitoring: MonitoringState,
): MonitoringRefusal | undefined =>
  monitoring.status === 'muted' || monitoring.status === 'refused'
    ? monitoring.refusal
    : undefined;

const isOutputSlow = (monitoring: MonitoringState) => {
  const kind = getRefusal(monitoring)?.kind;
  return (
    kind === 'output' ||
    (kind === 'unknownOutput' && monitoring.status === 'muted')
  );
};

export type OwnVoiceAdvice =
  | { kind: 'app' | 'wired' | 'wiredAndOwn' | 'own' | 'ready' }
  | { kind: 'untimed' | 'unknownOutput' }
  | { kind: 'late' | 'littleLate'; delayMs: number };

export const isAboutMicrophone = (advice: OwnVoiceAdvice): boolean =>
  advice.kind === 'own' || advice.kind === 'wiredAndOwn';

const getDelayAdvice = (monitoring: MonitoringState): OwnVoiceAdvice => {
  const refusal = getRefusal(monitoring);
  if (refusal?.kind === 'late') {
    return { kind: 'late', delayMs: refusal.delayMs };
  }
  if (refusal?.kind === 'untimed' || refusal?.kind === 'unknownOutput') {
    return { kind: refusal.kind };
  }
  if (monitoring.status === 'heard' && monitoring.delayMs > noticedDelayMs) {
    return { kind: 'littleLate', delayMs: monitoring.delayMs };
  }
  return { kind: 'ready' };
};

export const getOwnVoiceAdvice = (
  state: OwnVoiceAdviceState,
): OwnVoiceAdvice => {
  const { monitoring } = state;
  if (monitoring.status === 'unavailable') {
    return { kind: 'app' };
  }
  const outputSlow = isOutputSlow(monitoring);
  if (isMicrophoneSlow(state)) {
    return { kind: outputSlow ? 'wiredAndOwn' : 'own' };
  }
  return outputSlow ? { kind: 'wired' } : getDelayAdvice(monitoring);
};
