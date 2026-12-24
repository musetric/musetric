import {
  type AudioOutputKind,
  resolveAudioInputDevice,
} from '@musetric/audio/recording';
import {
  type EngineState,
  getOutputDeviceId,
  getOutputKind,
} from '../state.js';
import { type MonitoringRefusal } from './voiceState.js';

const headphones: readonly AudioOutputKind[] = ['wired', 'usb', 'usbHeadset'];

type VoiceRouteState = Pick<
  EngineState,
  | 'audioDevices'
  | 'microphoneDeviceId'
  | 'audioOutputDeviceId'
  | 'outputCorrectionFrameCount'
>;

export const getVoiceRoute = (state: VoiceRouteState): string => {
  const input = resolveAudioInputDevice(state.audioDevices, {
    explicitDeviceId: state.microphoneDeviceId,
  });
  return [
    input?.deviceId,
    getOutputDeviceId(state),
    getOutputKind(state),
    state.outputCorrectionFrameCount,
  ].join(' ');
};

export const findOutputRefusal = (
  state: VoiceRouteState,
): MonitoringRefusal | undefined => {
  const output = getOutputKind(state);
  return output === undefined || headphones.includes(output)
    ? undefined
    : { kind: 'output', output };
};
