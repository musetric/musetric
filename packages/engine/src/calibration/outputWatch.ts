import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineState, getOutputDeviceId } from '../state.js';
import { type CalibrationDevices } from './devices.js';

export type CalibrationOutputWatch = {
  changed: Promise<void>;
  hasChanged: () => Promise<boolean>;
  lagGrew: () => boolean;
  stop: () => void;
};

export const watchCalibrationOutput = (
  store: Store<EngineState>,
  devices: CalibrationDevices,
  microphone: EngineMicrophone,
): CalibrationOutputWatch => {
  const output = getOutputDeviceId(store.get());
  const roundTrip = microphone.exactRoundTripLatency;
  const changed = Promise.withResolvers<void>();
  const stop = store.subscribe(getOutputDeviceId, () => {
    changed.resolve();
  });
  return {
    changed: changed.promise,
    hasChanged: async () => {
      await devices.refresh();
      return getOutputDeviceId(store.get()) !== output;
    },
    lagGrew: () =>
      roundTrip !== undefined &&
      (microphone.exactRoundTripLatency ?? roundTrip) > roundTrip,
    stop,
  };
};
