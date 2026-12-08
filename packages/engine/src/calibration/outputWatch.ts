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
  lagGrew: () => boolean;
  stop: () => void;
};

export const watchCalibrationOutput = (
  store: Store<EngineState>,
  devices: CalibrationDevices,
  microphone: EngineMicrophone,
): CalibrationOutputWatch => {
  const output = readOutputDeviceId(store.get());
  const roundTrip = microphone.exactRoundTripLatency;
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
    lagGrew: () =>
      roundTrip !== undefined &&
      (microphone.exactRoundTripLatency ?? roundTrip) > roundTrip,
    stop,
  };
};
