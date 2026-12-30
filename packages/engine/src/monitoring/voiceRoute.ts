import { type AudioOutputKind } from '@musetric/audio/recording';
import { type EngineState, getOutputKind } from '../state.js';
import { headphonesAreOn } from './keptAnswer.js';
import { type MonitoringRefusal } from './voiceState.js';

const headphones: readonly AudioOutputKind[] = ['wired', 'usb', 'usbHeadset'];

type OutputState = Pick<EngineState, 'audioDevices' | 'audioOutputDeviceId'>;

export const mayPlayToSpeakers = (state: OutputState): boolean =>
  getOutputKind(state) === 'usb' && !headphonesAreOn.load();

export const findOutputRefusal = (
  state: OutputState,
): MonitoringRefusal | undefined => {
  const output = getOutputKind(state);
  return output === undefined || headphones.includes(output)
    ? undefined
    : { kind: 'output', output };
};
