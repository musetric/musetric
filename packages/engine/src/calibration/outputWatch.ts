import { resolveAudioOutputDevice } from '@musetric/audio/recording';
import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';
import { type CalibrationDevices } from './devices.js';

const readOutputDeviceId = (state: EngineState) =>
  resolveAudioOutputDevice(state.audioDevices, {
    explicitDeviceId: state.audioOutputDeviceId,
  })?.deviceId;

export type CalibrationOutputWatch = {
  changed: Promise<void>;
  hasChanged: () => Promise<boolean>;
  stop: () => void;
};

export const watchCalibrationOutput = (
  store: Store<EngineState>,
  devices: CalibrationDevices,
  microphone: EngineMicrophone,
): CalibrationOutputWatch => {
  const output = readOutputDeviceId(store.get());
  const changed = Promise.withResolvers<void>();
  const change = () => {
    changed.resolve();
  };
  const unwatchOutput = store.subscribe(readOutputDeviceId, change);
  const unwatchRoundTrip = microphone.subscribeRoundTrip?.(change);
  return {
    changed: changed.promise,
    hasChanged: async () => {
      await devices.refresh();
      return readOutputDeviceId(store.get()) !== output;
    },
    stop: () => {
      unwatchOutput();
      unwatchRoundTrip?.();
    },
  };
};
