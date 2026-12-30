import { type AudioOutputKind } from '@musetric/audio/recording';
import { type EngineState, getOutputKind } from '../state.js';
import { type MonitoringRefusal } from './voiceState.js';

const headphones: readonly AudioOutputKind[] = ['wired', 'usb', 'usbHeadset'];

export const findOutputRefusal = (
  state: Pick<EngineState, 'audioDevices' | 'audioOutputDeviceId'>,
): MonitoringRefusal | undefined => {
  const output = getOutputKind(state);
  return output === undefined || headphones.includes(output)
    ? undefined
    : { kind: 'output', output };
};
