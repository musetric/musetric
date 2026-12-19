import { type AudioDevice } from '@musetric/audio/recording';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type EngineAudioSession,
  type EngineMicrophone,
  type EngineMicrophoneRequest,
} from '../../audioSession/engineAudioSession.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type VoiceLevelAudio } from '../audio.js';
import { createEngineVoiceLevel } from '../index.js';
import { type HeardVoice } from '../level.js';
import { monitorLevelStorageKey, voiceLevelStorageKey } from '../store.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const device = (
  kind: AudioDevice['kind'],
  deviceId: string,
  label = deviceId,
): AudioDevice => ({ deviceId, groupId: deviceId, kind, label });

const sung = (loudnessDb: number, sungSeconds = 8): HeardVoice => ({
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
};

const openStand = (options: StandOptions = {}) => {
  const storage = new Map(Object.entries(options.stored ?? {}));
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
    removeItem: storage.delete.bind(storage),
  });
  const store = createStore(initialEngineState);
  store.update((state) => {
    state.audioDevices = [
      device('audioinput', 'left'),
      device('audioinput', 'right'),
      device('audioinput', 'phone', ''),
      device('audiooutput', 'speaker', 'Speaker'),
      device('audiooutput', 'headphones', 'Headphones'),
    ];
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
    openMicrophone: async (request: EngineMicrophoneRequest) => {
      calls.push(`open ${request.deviceId ?? 'default'}`);
      return Promise.resolve(fake<EngineMicrophone>({}));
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
  const voiceLevel = createEngineVoiceLevel({ store, audioSession, audio });
  const singTake = async (voice: HeardVoice) => {
    heard = voice;
    const listening = await voiceLevel.listen();
    listening.sing();
    return listening.finish();
  };
  const choose = (deviceId: string) => {
    store.update((state) => {
      state.microphoneDeviceId = deviceId;
    });
  };
  return { store, storage, calls, voiceLevel, singTake, choose };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the level of the voice', () => {
  it('raises a voice sung at -40 LUFS by 23.5 dB to the level of a take', async () => {
    const stand = openStand();
    expect(await stand.singTake(sung(-40))).toEqual({
      kind: 'measured',
      gainDb: 23.5,
      wantedGainDb: 23.5,
      overFloorDb: 30,
    });
    expect(stand.calls).toEqual([
      'open left',
      'listen',
      'sing',
      'finish',
      'close',
    ]);
  });

  it('says a level past +45 dB rather than raising the room with it', async () => {
    const stand = openStand();
    expect(await stand.singTake(sung(-70))).toEqual({
      kind: 'measured',
      gainDb: 45,
      wantedGainDb: 53.5,
      overFloorDb: 30,
    });
  });

  it('keeps nothing after less than 3 s of singing', async () => {
    const stand = openStand();
    const measure = await stand.singTake(sung(-40, 2.9));
    expect(measure).toEqual({
      kind: 'short',
      sungSeconds: 2.9,
      singingSeconds: 8,
    });
    expect(stand.storage.has(voiceLevelStorageKey)).toBe(false);
    expect(stand.store.get().voiceLevel.set).toBe(false);
  });

  it('restores the level of each microphone when the input changes', () => {
    const stand = openStand();
    stand.voiceLevel.keep(12);
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 12,
      set: true,
    });
    stand.choose('right');
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: 0,
      set: false,
    });
    stand.choose('left');
    expect(stand.store.get().voiceLevel.gainDb).toBe(12);
    expect(JSON.parse(stand.storage.get(voiceLevelStorageKey) ?? '')).toEqual({
      'audioinput:left': { gainDb: 12 },
    });
  });

  it('raises the unset microphone of a phone by 18 dB', async () => {
    const stand = openStand({ builtInIds: ['phone'] });
    stand.choose('phone');
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel).toMatchObject({
        gainDb: 18,
        set: false,
      });
    });
  });

  it('refuses the step while the speaker of a phone sings into its microphone', async () => {
    const stand = openStand({ builtInIds: ['phone'] });
    stand.choose('phone');
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'speaker';
    });
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(true);
    });
    expect(stand.store.get().voiceLevel.refused).toBe(true);
    await expect(stand.voiceLevel.listen()).rejects.toThrow();
    expect(stand.calls).toEqual([]);
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'headphones';
    });
    expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(false);
    expect(stand.store.get().voiceLevel.refused).toBe(false);
  });

  it('takes the step on the speaker of a phone where the engine takes the song out of the microphone', async () => {
    const stand = openStand({ builtInIds: ['phone'], takesOutSong: true });
    stand.choose('phone');
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'speaker';
    });
    await vi.waitFor(() => {
      expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(true);
    });
    expect(stand.store.get().voiceLevel.refused).toBe(false);
    expect(await stand.singTake(sung(-40))).toMatchObject({
      kind: 'measured',
      gainDb: 23.5,
    });
    expect(stand.calls).toEqual([
      'open phone',
      'listen',
      'sing',
      'finish',
      'close',
    ]);
  });

  it('hears the song only through the output that the system calls built in', () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.audioDevices = [
        { ...device('audioinput', 'laptop'), sourceKind: 'builtIn' },
        {
          ...device('audiooutput', 'interface', 'Speakers (USB Audio)'),
          sourceKind: 'unknown',
        },
        {
          ...device('audiooutput', 'built in', 'Speakers'),
          sourceKind: 'builtIn',
        },
      ];
      state.microphoneDeviceId = 'laptop';
      state.audioOutputDeviceId = 'interface';
    });
    expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(false);
    stand.store.update((state) => {
      state.audioOutputDeviceId = 'built in';
    });
    expect(stand.store.get().voiceLevel.songReachesMicrophone).toBe(true);
  });

  it('carries over the level of a voice measured for the headphones', () => {
    const stand = openStand({
      stored: {
        [monitorLevelStorageKey]: JSON.stringify({
          'audioinput:left': { balance: 10, level: 4, calibrated: true },
          'audioinput:right': { balance: 32, level: 32, calibrated: true },
          'audioinput:phone': { balance: 8, level: 8, calibrated: false },
        }),
      },
    });
    expect(stand.store.get().voiceLevel).toMatchObject({
      gainDb: expect.closeTo(8.5, 6),
      set: true,
    });
    stand.choose('right');
    expect(stand.store.get().voiceLevel.set).toBe(false);
    expect(stand.storage.has(monitorLevelStorageKey)).toBe(false);
    expect(
      Object.keys(JSON.parse(stand.storage.get(voiceLevelStorageKey) ?? '')),
    ).toEqual(['audioinput:left']);
  });

  it('drops a broken stored level', () => {
    const stand = openStand({
      stored: {
        [voiceLevelStorageKey]: JSON.stringify({
          'audioinput:left': { gainDb: 'loud' },
          'audioinput:right': { gainDb: 60 },
        }),
      },
    });
    expect(stand.store.get().voiceLevel.set).toBe(false);
    stand.choose('right');
    expect(stand.store.get().voiceLevel.set).toBe(false);
  });
});
