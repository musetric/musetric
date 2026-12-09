import { type AudioDevice } from '@musetric/audio/recording';
import { describe, expect, it, vi } from 'vitest';
import {
  type EngineAudioSession,
  type NativePhone,
} from '../../audioSession/engineAudioSession.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createEngineMonitoring } from '../index.js';
import {
  type MeasuredVoice,
  type MonitoringBridge,
  type MonitoringChange,
  type MonitoringOpening,
} from '../protocol.js';
import { measureVoiceLevel } from '../voiceLevel.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const storageKey = 'musetric.monitoring.voiceLevelByInput';

const sung = (loudnessDb: number, sungSeconds = 8): MeasuredVoice => ({
  loudnessDb,
  truePeakDb: loudnessDb + 12,
  sungSeconds,
  heardSeconds: 8,
  lostFrames: 0,
});

const microphone = (deviceId: string): AudioDevice => ({
  deviceId,
  groupId: deviceId,
  kind: 'audioinput',
  label: deviceId,
});

const openStand = (stored?: string) => {
  const storage = new Map<string, string>();
  if (stored !== undefined) {
    storage.set(storageKey, stored);
  }
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const store = createStore(initialEngineState);
  let measured = sung(-36);
  const listeners = new Set<(change: MonitoringChange) => void>();
  const engineOpened = new Set<() => void>();
  const answers: PromiseWithResolvers<MonitoringOpening>[] = [];
  const calls: string[] = [];
  const phones: NativePhone[] = [];
  const bridge: MonitoringBridge = {
    openMonitoring: async (deviceId, phone, opening) => {
      calls.push(`open ${deviceId ?? 'default'} ${opening}`);
      phones.push(phone);
      const answer = Promise.withResolvers<MonitoringOpening>();
      answers.push(answer);
      return answer.promise;
    },
    closeMonitoring: async () => {
      calls.push('close');
      return Promise.resolve();
    },
    setMonitorLevel: async (level) => {
      calls.push(`level ${level}`);
      return Promise.resolve();
    },
    setMonitorReverb: async (level) => {
      calls.push(`reverb ${level}`);
      return Promise.resolve();
    },
    startVoiceLoudness: async () => {
      calls.push('listen');
      return Promise.resolve();
    },
    finishVoiceLoudness: async () => {
      calls.push('measure');
      return Promise.resolve(measured);
    },
    listenMonitoring: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    listenEngineOpened: (listener) => {
      engineOpened.add(listener);
      return () => {
        engineOpened.delete(listener);
      };
    },
  };
  const audioSession = fake<EngineAudioSession>({
    prepareNativeInput: async () =>
      Promise.resolve({ model: 'SM-S928B', builtInIds: ['22'] }),
    readMicrophoneDenial: () => undefined,
  });
  const monitoring = createEngineMonitoring({
    store,
    audioSession,
    monitoring: bridge,
  });
  const tell = (change: MonitoringChange) => {
    for (const listener of listeners) {
      listener(change);
    }
  };
  const answer = async (index: number, opening: MonitoringOpening) => {
    await vi.waitFor(() => {
      expect(answers.length).toBeGreaterThan(index);
    });
    answers[index]?.resolve(opening);
  };
  const reopenEngine = () => {
    for (const listener of engineOpened) {
      listener();
    }
  };
  const sing = (voice: MeasuredVoice) => {
    measured = voice;
  };
  return {
    store,
    monitoring,
    tell,
    answer,
    reopenEngine,
    calls,
    phones,
    storage,
    sing,
  };
};

const heard: MonitoringOpening = {
  kind: 'heard',
  deviceId: '7',
  delayMs: 14.2,
};

const speaker = { kind: 'output', output: 'speaker' } as const;

describe('the voice in the headphones', () => {
  it('waits on the speaker, then follows the voice heard and lost', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, { kind: 'muted', refusal: speaker });
    await opened;
    expect(stand.store.get().monitoring).toEqual({
      status: 'muted',
      refusal: speaker,
    });
    stand.tell({ type: 'monitoring', opening: 1, delayMs: 15.1 });
    expect(stand.store.get().monitoring).toEqual({
      status: 'heard',
      delayMs: 15.1,
    });
    stand.tell({ type: 'monitoringLost', opening: 1, reason: 'it broke' });
    expect(stand.store.get().monitoring).toEqual({ status: 'lost' });
    stand.monitoring.close();
    expect(stand.calls.at(-1)).toBe('close');
  });

  it('tells the engine the phone, whose built-in microphone it hears through its curve', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    expect(stand.phones).toEqual([{ model: 'SM-S928B', builtInIds: ['22'] }]);
  });

  it('starts with the reverb off', async () => {
    const stand = openStand();
    expect(stand.store.get().monitorReverb).toBe(0);
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    expect(stand.calls).toContain('reverb 0');
  });

  it('keeps a change told before the answer of its opening', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 1');
    });
    stand.tell({ type: 'monitoring', opening: 1, muted: speaker });
    await stand.answer(0, heard);
    await opened;
    expect(stand.store.get().monitoring).toEqual({
      status: 'muted',
      refusal: speaker,
    });
  });

  it('asks nothing of the engine after a close during the opening', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    stand.monitoring.close();
    await opened;
    expect(stand.calls).toEqual(['close']);
    expect(stand.store.get().monitoring).toEqual({ status: 'off' });
  });

  it('forgets an answer and a loss of an earlier opening', async () => {
    const stand = openStand();
    const first = stand.monitoring.open();
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 1');
    });
    stand.monitoring.close();
    const second = stand.monitoring.open();
    await vi.waitFor(() => {
      expect(stand.calls).toContain('open default 3');
    });
    stand.tell({ type: 'monitoringLost', opening: 1, reason: 'closed' });
    await stand.answer(1, heard);
    await second;
    await stand.answer(0, heard);
    await first;
    expect(stand.store.get().monitoring).toEqual({
      status: 'heard',
      delayMs: 14.2,
    });
  });

  it('opens the voice again in an engine opened again', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.reopenEngine();
    await stand.answer(1, { ...heard, delayMs: 16 });
    await vi.waitFor(() => {
      expect(stand.store.get().monitoring).toEqual({
        status: 'heard',
        delayMs: 16,
      });
    });
    expect(stand.calls.filter((call) => call.startsWith('open'))).toEqual([
      'open default 1',
      'open default 2',
    ]);
  });

  it('opens another microphone only after the take', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.store.update((state) => {
      state.transport.recording = true;
    });
    stand.store.update((state) => {
      state.microphoneDeviceId = '9';
    });
    expect(stand.calls).not.toContain('close');
    stand.store.update((state) => {
      state.transport.recording = false;
    });
    await vi.waitFor(() => {
      expect(stand.calls.at(-1)).toBe('open 9 3');
    });
  });

  it('opens the voice silent during a calibration', async () => {
    const stand = openStand();
    stand.monitoring.setLevel(0.8);
    stand.store.update((state) => {
      state.calibrating = true;
    });
    const opened = stand.monitoring.open();
    await stand.answer(0, heard);
    await opened;
    stand.monitoring.setLevel(0.6);
    stand.store.update((state) => {
      state.calibrating = false;
    });
    expect(stand.calls.filter((call) => call.startsWith('level'))).toEqual([
      'level 0.8',
      'level 0',
      'level 0',
      'level 0.6',
    ]);
  });
});

describe('the level of the voice', () => {
  it('sets the voice 6 dB over a song of -14 LUFS', () => {
    expect(measureVoiceLevel(sung(-36))).toEqual({
      kind: 'measured',
      level: expect.closeTo(25.12, 2),
      wantedLevel: expect.closeTo(25.12, 2),
    });
  });

  it('says a level over 32 rather than cutting it in silence', () => {
    expect(measureVoiceLevel(sung(-50))).toEqual({
      kind: 'measured',
      level: 32,
      wantedLevel: expect.closeTo(125.89, 2),
    });
  });

  it('keeps nothing after less than 3 s of singing', async () => {
    const stand = openStand();
    stand.sing(sung(-36, 2.9));
    await stand.monitoring.startLevelMeasure();
    const measure = await stand.monitoring.finishLevelMeasure();
    expect(measure).toEqual({ kind: 'short', sungSeconds: 2.9 });
    expect(stand.calls).toEqual(['listen', 'measure']);
    expect(stand.storage.has(storageKey)).toBe(false);
    expect(stand.store.get().monitorCalibrated).toBe(false);
  });

  it('restores the level of each microphone when the input changes', () => {
    const stand = openStand();
    stand.store.update((state) => {
      state.audioDevices = [microphone('left'), microphone('right')];
      state.microphoneDeviceId = 'left';
    });
    stand.monitoring.keepLevel(5);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'right';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 8,
      monitorBalance: 8,
      monitorCalibrated: false,
    });
    stand.monitoring.setLevel(3);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'left';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 5,
      monitorBalance: 5,
      monitorCalibrated: true,
    });
    expect(JSON.parse(stand.storage.get(storageKey) ?? '{}')).toEqual({
      'audioinput:left': { balance: 5, level: 5, calibrated: true },
      'audioinput:right': { balance: 8, level: 3, calibrated: false },
    });
  });

  it('gives a broken stored level the default of 8', () => {
    const stand = openStand(
      JSON.stringify({
        'audioinput:left': { balance: 'loud', level: 2, calibrated: true },
        'audioinput:right': { balance: 4, level: 2, calibrated: true },
      }),
    );
    stand.store.update((state) => {
      state.audioDevices = [microphone('left'), microphone('right')];
      state.microphoneDeviceId = 'left';
    });
    expect(stand.store.get().monitorLevel).toBe(8);
    stand.store.update((state) => {
      state.microphoneDeviceId = 'right';
    });
    expect(stand.store.get()).toMatchObject({
      monitorLevel: 2,
      monitorBalance: 4,
    });
  });
});
