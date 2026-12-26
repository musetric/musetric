import { type api } from '@musetric/api';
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
import { watchRoute } from '../common/routeWatch.js';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type VoiceLevelState } from '../state.js';
import { type VoiceLevelAudio } from './audio.js';
import { readLeadOffsetDb } from './lead.js';
import {
  clampGainDb,
  measureVoiceLevel,
  mostUnlimitedGainDb,
  phoneMicrophoneGainDb,
  standVoice,
  voiceDbAt,
  type VoiceLevelMeasure,
} from './level.js';
import { createVoiceLevelStore } from './store.js';

const unrecorded = 'This engine records no voice';
const heardSong =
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
  keep: () => boolean;
};

export type HeardBesideSinger = {
  heardDb: number;
  asideDb: number;
};

export type VoiceTrial = {
  keep: () => void;
  end: () => void;
};

export type EngineVoiceLevel = {
  setLead: (leadDb: number | undefined) => void;
  keepHeard: (heard: HeardBesideSinger) => void;
  tryHeard: (heardDb: number) => VoiceTrial;
  setGain: (gainDb: number) => void;
  forget: () => void;
  holdUnlimited: () => () => void;
  skip: () => () => void;
  listen: (
    lead: api.leadLoudness.get.Response | undefined,
  ) => Promise<EngineVoiceListening>;
};

export type CreateEngineVoiceLevelOptions = {
  store: Store<EngineStoreState>;
  audioSession: EngineAudioSession;
  audio: VoiceLevelAudio | undefined;
  sampleRate: number;
  readPosition: () => number;
};

export const createEngineVoiceLevel = (
  options: CreateEngineVoiceLevelOptions,
): EngineVoiceLevel => {
  const { store, audioSession, audio, sampleRate, readPosition } = options;
  const kept = createVoiceLevelStore();
  let phone = noPhone;
  let skipped = false;
  let unlimited = false;

  const unsetGainDb = (input: AudioDevice | undefined) =>
    isPhoneMicrophone(input, phone) ? phoneMicrophoneGainDb : 0;

  const standIn = (state: EngineStoreState) => {
    const input = inputOf(state);
    return standVoice(
      kept.find(inputKeyOf(input)) ?? {},
      unsetGainDb(input),
      state.leadLoudnessDb,
    );
  };

  const levelOf = (state: EngineStoreState): VoiceLevelState => {
    const input = inputOf(state);
    const inputKey = inputKeyOf(input);
    const set = kept.isKept(inputKey);
    const reaches = songReachesMicrophone(state, phone);
    const refused = reaches && audio?.takesOutSong !== true;
    const unknown = !input?.deviceId && !kept.isEmpty();
    const { gainDb, asideDb, besideGainDb } = standIn(state);
    const sung = kept.find(inputKey)?.voiceDb !== undefined;
    return {
      inputKey,
      gainDb: unlimited ? Math.min(gainDb, mostUnlimitedGainDb) : gainDb,
      asideDb,
      singerGainDb: sung ? besideGainDb : undefined,
      set,
      songReachesMicrophone: reaches,
      refused,
      missing: audio !== undefined && !set && !refused && !unknown && !skipped,
    };
  };

  const refresh = () => {
    const next = levelOf(store.get());
    const { voiceLevel } = store.get();
    if (
      next.inputKey === voiceLevel.inputKey &&
      next.gainDb === voiceLevel.gainDb &&
      next.asideDb === voiceLevel.asideDb &&
      next.singerGainDb === voiceLevel.singerGainDb &&
      next.set === voiceLevel.set &&
      next.songReachesMicrophone === voiceLevel.songReachesMicrophone &&
      next.refused === voiceLevel.refused &&
      next.missing === voiceLevel.missing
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
    setLead: (leadDb) => {
      store.update((state) => {
        state.leadLoudnessDb = leadDb;
      });
      refresh();
    },
    setGain: (gainDb) => {
      const { inputKey } = store.get().voiceLevel;
      const { besideGainDb } = standIn(store.get());
      const asideDb = clampGainDb(gainDb) - besideGainDb;
      kept.keep(inputKey, { ...kept.find(inputKey), asideDb });
      refresh();
    },
    forget: () => {
      kept.forget(store.get().voiceLevel.inputKey);
      refresh();
    },
    holdUnlimited: () => {
      unlimited = true;
      refresh();
      return () => {
        unlimited = false;
        refresh();
      };
    },
    skip: () => {
      skipped = true;
      refresh();
      return () => {
        skipped = false;
        refresh();
      };
    },
    tryHeard: (heardDb) => {
      const { voiceLevel, leadLoudnessDb } = store.get();
      const { inputKey, gainDb } = voiceLevel;
      const voice = {
        voiceDb: voiceDbAt(gainDb - heardDb, leadLoudnessDb),
        asideDb: heardDb,
      };
      const isTried = () => kept.find(inputKey) === voice;
      kept.tryOut(inputKey, voice);
      refresh();
      return {
        keep: () => {
          if (isTried()) {
            kept.keep(inputKey, voice);
            refresh();
          }
        },
        end: () => {
          if (isTried()) {
            kept.endTrial();
            refresh();
          }
        },
      };
    },
    keepHeard: (heard) => {
      const { voiceLevel, leadLoudnessDb } = store.get();
      const { inputKey, gainDb } = voiceLevel;
      kept.keep(inputKey, {
        voiceDb: voiceDbAt(gainDb - heard.heardDb, leadLoudnessDb),
        asideDb: heard.asideDb,
      });
      refresh();
    },
    listen: async (lead) => {
      if (!audio) {
        throw new Error(unrecorded);
      }
      if (store.get().voiceLevel.refused) {
        throw new Error(heardSong);
      }
      let changed = false;
      const routeChanged = () => changed;
      const unwatch = watchRoute(store, () => {
        changed = true;
      });
      const audioDevices = await audioSession
        .enumerateDevices()
        .catch((error: unknown) => {
          unwatch();
          throw error;
        });
      const input = inputOf({ ...store.get(), audioDevices });
      const inputKey = inputKeyOf(input);
      const inputId = input?.deviceId;
      const microphone = await audioSession
        .openMicrophone({ deviceId: input?.deviceId })
        .catch((error: unknown) => {
          unwatch();
          throw error;
        });
      try {
        const openedId = microphone.getSettings().deviceId;
        if (
          routeChanged() ||
          (inputId !== undefined &&
            openedId &&
            openedId !== '0' &&
            openedId !== inputId)
        ) {
          throw new Error('The audio route changed during the voice level');
        }
        const listening = await audio.listen(microphone);
        if (routeChanged()) {
          await listening.finish();
          throw new Error('The audio route changed during the voice level');
        }
        let measured: VoiceLevelMeasure | undefined = undefined;
        let fromSeconds = 0;
        const readOffsetDb = (seconds: number) =>
          lead
            ? readLeadOffsetDb(lead, {
                fromSeconds,
                seconds: seconds * store.get().tempoRatio,
              })
            : 0;
        return {
          sing: () => {
            fromSeconds = readPosition() / sampleRate;
            listening.sing();
          },
          finish: async () => {
            try {
              const heard = await listening.finish();
              if (routeChanged()) {
                throw new Error(
                  'The audio route changed during the voice level',
                );
              }
              measured = measureVoiceLevel(heard, {
                leadDb: store.get().leadLoudnessDb,
                offsetDb: readOffsetDb(heard.singingSeconds),
              });
              return measured;
            } finally {
              unwatch();
              audioSession.closeMicrophone(microphone);
            }
          },
          keep: () => {
            if (
              measured?.kind !== 'measured' ||
              inputOf(store.get())?.deviceId !== inputId
            ) {
              return false;
            }
            kept.keep(inputKey, { voiceDb: measured.voiceDb });
            refresh();
            return true;
          },
        };
      } catch (error) {
        unwatch();
        audioSession.closeMicrophone(microphone);
        throw error;
      }
    },
  };
};
