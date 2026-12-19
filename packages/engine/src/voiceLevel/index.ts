import {
  type AudioDevice,
  classifyAudioInputDevice,
  classifyAudioOutputDevice,
  getAudioDeviceKey,
  resolveAudioInputDevice,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import {
  type EngineAudioSession,
  type NativePhone,
} from '../audioSession/engineAudioSession.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type VoiceLevelState } from '../state.js';
import { type VoiceLevelAudio } from './audio.js';
import {
  measureVoiceLevel,
  phoneMicrophoneGainDb,
  type VoiceLevelMeasure,
} from './level.js';
import { createVoiceLevelStore } from './store.js';

const unrecorded = 'This engine records no voice';
const refused =
  'Through the built-in speaker the built-in microphone hears the song';

const noPhone: NativePhone = { model: '', builtInIds: [] };

type Route = Pick<
  EngineStoreState,
  'audioDevices' | 'microphoneDeviceId' | 'audioOutputDeviceId'
>;

const inputOf = (state: Route) =>
  resolveAudioInputDevice(state.audioDevices, {
    explicitDeviceId: state.microphoneDeviceId,
  });

const inputKeyOf = (input: AudioDevice | undefined) =>
  input ? getAudioDeviceKey(input) : 'audioinput:unknown';

const isPhoneMicrophone = (
  input: AudioDevice | undefined,
  phone: NativePhone,
) => input !== undefined && phone.builtInIds.includes(input.deviceId);

export const songReachesMicrophone = (
  state: Route,
  phone: NativePhone,
): boolean => {
  const input = inputOf(state);
  const output = resolveAudioOutputDevice(state.audioDevices, {
    explicitDeviceId: state.audioOutputDeviceId,
  });
  const builtInInput =
    isPhoneMicrophone(input, phone) ||
    (input !== undefined && classifyAudioInputDevice(input) === 'builtIn');
  return (
    builtInInput &&
    output !== undefined &&
    classifyAudioOutputDevice(output) === 'builtIn'
  );
};

export type EngineVoiceListening = {
  sing: () => void;
  finish: () => Promise<VoiceLevelMeasure>;
};

export type EngineVoiceLevel = {
  listen: () => Promise<EngineVoiceListening>;
  keep: (gainDb: number) => void;
};

export type CreateEngineVoiceLevelOptions = {
  store: Store<EngineStoreState>;
  audioSession: EngineAudioSession;
  audio: VoiceLevelAudio | undefined;
};

export const createEngineVoiceLevel = (
  options: CreateEngineVoiceLevelOptions,
): EngineVoiceLevel => {
  const { store, audioSession, audio } = options;
  const kept = createVoiceLevelStore();
  let phone = noPhone;

  const levelOf = (state: Route): VoiceLevelState => {
    const input = inputOf(state);
    const found = kept.find(inputKeyOf(input));
    const reaches = songReachesMicrophone(state, phone);
    return {
      gainDb:
        found ?? (isPhoneMicrophone(input, phone) ? phoneMicrophoneGainDb : 0),
      set: found !== undefined,
      songReachesMicrophone: reaches,
      refused: reaches && audio?.takesOutSong !== true,
    };
  };

  const refresh = () => {
    const next = levelOf(store.get());
    const { voiceLevel } = store.get();
    if (
      next.gainDb === voiceLevel.gainDb &&
      next.set === voiceLevel.set &&
      next.songReachesMicrophone === voiceLevel.songReachesMicrophone &&
      next.refused === voiceLevel.refused
    ) {
      return;
    }
    store.update((state) => {
      state.voiceLevel = next;
    });
  };

  refresh();
  audioSession
    .prepareNativeInput?.()
    .then((prepared) => {
      phone = prepared;
      refresh();
    })
    .catch((error: unknown) => {
      console.error(
        'The phone did not say which microphones are its own',
        error,
      );
    });
  store.subscribe((state) => state.audioDevices, refresh);
  store.subscribe((state) => state.microphoneDeviceId, refresh);
  store.subscribe((state) => state.audioOutputDeviceId, refresh);

  return {
    listen: async () => {
      if (!audio) {
        throw new Error(unrecorded);
      }
      if (store.get().voiceLevel.refused) {
        throw new Error(refused);
      }
      const input = inputOf(store.get());
      const microphone = await audioSession.openMicrophone({
        deviceId: input?.deviceId,
      });
      const listening = await audio
        .listen(microphone)
        .catch((error: unknown) => {
          audioSession.closeMicrophone(microphone);
          throw error;
        });
      return {
        sing: listening.sing,
        finish: async () => {
          try {
            return measureVoiceLevel(await listening.finish());
          } finally {
            audioSession.closeMicrophone(microphone);
          }
        },
      };
    },
    keep: (gainDb) => {
      kept.keep(inputKeyOf(inputOf(store.get())), gainDb);
      refresh();
    },
  };
};
