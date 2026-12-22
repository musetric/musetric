import {
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { type EngineState } from '../state.js';
import { type ReadonlyStore } from './store.js';

const watchShownDevice = (
  store: ReadonlyStore<EngineState>,
  read: (state: EngineState) => string | undefined,
  changed: () => void,
) => {
  let known = read(store.get());
  return store.subscribe(read, (deviceId) => {
    const shown = known !== undefined && known !== '';
    known = deviceId;
    if (shown) {
      changed();
    }
  });
};

export const watchRoute = (
  store: ReadonlyStore<EngineState>,
  changed: () => void,
) => {
  const unwatchInput = watchShownDevice(
    store,
    (state) =>
      resolveAudioInputDevice(state.audioDevices, {
        explicitDeviceId: state.microphoneDeviceId,
      })?.deviceId,
    changed,
  );
  const unwatchOutput = watchShownDevice(
    store,
    (state) =>
      resolveAudioOutputDevice(state.audioDevices, {
        explicitDeviceId: state.audioOutputDeviceId,
      })?.deviceId,
    changed,
  );
  return () => {
    unwatchInput();
    unwatchOutput();
  };
};
