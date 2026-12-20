import {
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import { type Store } from '../common/store.js';
import { type EngineState } from '../state.js';

export const watchTakePreparation = (
  store: Store<EngineState>,
  changed: () => void,
) => {
  const subscriptions = [
    store.subscribe((state) => state.microphoneDeviceId, changed),
    store.subscribe((state) => state.audioOutputDeviceId, changed),
    store.subscribe(
      (state) =>
        resolveAudioInputDevice(state.audioDevices, {
          explicitDeviceId: state.microphoneDeviceId,
        })?.deviceId,
      changed,
    ),
    store.subscribe(
      (state) =>
        resolveAudioOutputDevice(state.audioDevices, {
          explicitDeviceId: state.audioOutputDeviceId,
        })?.deviceId,
      changed,
    ),
    store.subscribe((state) => state.voiceLevel.gainDb, changed),
  ];
  return () => {
    subscriptions.forEach((unsubscribe) => {
      unsubscribe();
    });
  };
};
