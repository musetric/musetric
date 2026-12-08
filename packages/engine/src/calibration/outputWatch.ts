import { resolveAudioOutputDevice } from '@musetric/audio/recording';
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
): CalibrationOutputWatch => {
  const output = readOutputDeviceId(store.get());
  const changed = Promise.withResolvers<void>();
  const stop = store.subscribe(readOutputDeviceId, () => {
    changed.resolve();
  });
  return {
    changed: changed.promise,
    hasChanged: async () => {
      await devices.refresh();
      return readOutputDeviceId(store.get()) !== output;
    },
    stop,
  };
};
