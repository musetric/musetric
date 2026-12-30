import { type api } from '@musetric/api';
import { type AudioDevice } from '@musetric/audio/recording';
import { expect, vi } from 'vitest';
import {
  type EngineAudioSession,
  type EngineMicrophone,
  type EngineMicrophoneRequest,
} from '../../audioSession/engineAudioSession.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { type VoiceLevelAudio } from '../audio.js';
import { createEngineVoiceLevel } from '../index.js';
import { type HeardVoice } from '../level.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

export const device = (
  kind: AudioDevice['kind'],
  deviceId: string,
  label = deviceId,
): AudioDevice => ({ deviceId, groupId: deviceId, kind, label });

export const reverseOutputs = (devices: AudioDevice[]) => [
  ...devices.filter((item) => item.kind === 'audioinput'),
  ...devices.filter((item) => item.kind === 'audiooutput').toReversed(),
];

export const sung = (loudnessDb: number, sungSeconds = 8): HeardVoice => ({
  floorDb: loudnessDb - 30,
  loudnessDb,
  overFloorDb: 30,
  sungSeconds,
  singingSeconds: 8,
  lostSeconds: 0,
});

type StandOptions = {
  stored?: Record<string, string>;
  builtInIds?: string[];
  takesOutSong?: boolean;
  openedInputId?: string;
  hidden?: boolean;
};

export const openStand = (options: StandOptions = {}) => {
  const storage = new Map(Object.entries(options.stored ?? {}));
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
    removeItem: storage.delete.bind(storage),
  });
  const store = createStore(initialEngineState);
  const shownDevices = [
    device('audioinput', 'left'),
    device('audioinput', 'right'),
    device('audioinput', 'phone', ''),
    device('audiooutput', 'speaker', 'Speaker'),
    device('audiooutput', 'headphones', 'Headphones'),
  ];
  const hiddenDevices = [device('audioinput', ''), device('audiooutput', '')];
  let listed = options.hidden ? hiddenDevices : shownDevices;
  store.update((state) => {
    if (options.hidden) {
      state.audioDevices = hiddenDevices;
      return;
    }
    state.audioDevices = shownDevices;
    state.microphoneDeviceId = 'left';
    state.audioOutputDeviceId = 'headphones';
  });
  const calls: string[] = [];
  let heard = sung(-40);
  const audioSession = fake<EngineAudioSession>({
    prepareNativeInput: async () =>
      Promise.resolve({
        model: 'SM-S928B',
        builtInIds: options.builtInIds ?? [],
      }),
    enumerateDevices: async () => Promise.resolve(listed),
    subscribeDevices: () => () => undefined,
    openMicrophone: async (request: EngineMicrophoneRequest) => {
      calls.push(`open ${request.deviceId ?? 'default'}`);
      return Promise.resolve(
        fake<EngineMicrophone>({
          getSettings: () => ({
            deviceId: options.openedInputId ?? request.deviceId,
          }),
        }),
      );
    },
    closeMicrophone: () => {
      calls.push('close');
    },
  });
  const audio: VoiceLevelAudio = {
    takesOutSong: options.takesOutSong ?? false,
    listen: async () => {
      calls.push('listen');
      return Promise.resolve({
        sing: () => {
          calls.push('sing');
        },
        finish: async () => {
          calls.push('finish');
          return Promise.resolve(heard);
        },
      });
    },
  };
  let position = 0;
  const route = createStageRoute({
    store,
    audioOutput: { supportsDeviceSelection: true },
    audioSession,
  });
  route.start(async () => Promise.resolve());
  listed = shownDevices;
  const voiceLevel = createEngineVoiceLevel({
    store,
    route,
    audioSession,
    audio,
    sampleRate: 48_000,
    readPosition: () => position,
  });
  const seek = (seconds: number) => {
    position = seconds * 48_000;
  };
  const singTake = async (
    voice: HeardVoice,
    lead?: api.leadLoudness.get.Response,
  ) => {
    heard = voice;
    const listening = await voiceLevel.listen(lead);
    listening.sing();
    return listening.finish();
  };
  const keepVoice = async (voiceDb: number) => {
    heard = sung(voiceDb);
    const listening = await voiceLevel.listen(undefined);
    listening.sing();
    await listening.finish();
    expect(listening.keep()).toBe(true);
  };
  return {
    store,
    storage,
    calls,
    voiceLevel,
    seek,
    singTake,
    choose: route.chooseInput,
    keepVoice,
    route,
    list: (devices: AudioDevice[]) => {
      listed = devices;
    },
  };
};
