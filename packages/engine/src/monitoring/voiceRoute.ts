import {
  type AudioOutputKind,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { type EngineState, type MonitoringRefusal } from '../state.js';

const headphones: readonly AudioOutputKind[] = ['wired', 'usb', 'usbHeadset'];

type VoiceRouteState = Pick<
  EngineState,
  | 'audioDevices'
  | 'microphoneDeviceId'
  | 'audioOutputDeviceId'
  | 'outputCorrectionFrameCount'
>;

const outputOf = (state: VoiceRouteState) =>
  resolveAudioOutputDevice(state.audioDevices, {
    explicitDeviceId: state.audioOutputDeviceId,
  });

export const getVoiceRoute = (state: VoiceRouteState): string => {
  const input = resolveAudioInputDevice(state.audioDevices, {
    explicitDeviceId: state.microphoneDeviceId,
  });
  const output = outputOf(state);
  return [
    input?.deviceId,
    output?.deviceId,
    output?.outputKind,
    state.outputCorrectionFrameCount,
  ].join(' ');
};

export const findOutputRefusal = (
  state: VoiceRouteState,
): MonitoringRefusal | undefined => {
  const output = outputOf(state)?.outputKind;
  return output === undefined || headphones.includes(output)
    ? undefined
    : { kind: 'output', output };
};
