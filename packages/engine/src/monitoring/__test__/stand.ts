import { type AudioDevice } from '@musetric/audio/recording';
import { expect, vi } from 'vitest';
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

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

export const storageKey = 'musetric.monitoring.voiceLevelByInput';

export const sung = (loudnessDb: number, sungSeconds = 8): MeasuredVoice => ({
  loudnessDb,
  truePeakDb: loudnessDb + 12,
  sungSeconds,
  heardSeconds: 8,
  lostFrames: 0,
});

export const microphone = (deviceId: string): AudioDevice => ({
  deviceId,
  groupId: deviceId,
  kind: 'audioinput',
  label: deviceId,
});

export const openStand = (stored?: string) => {
  const storage = new Map<string, string>();
  if (stored !== undefined) {
    storage.set(storageKey, stored);
  }
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const store = createStore(initialEngineState);
  let measured = sung(-33);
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
    readMicrophoneRefusal: () => undefined,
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

export const heard = {
  kind: 'heard',
  deviceId: '7',
  delayMs: 14.2,
} satisfies MonitoringOpening;

export const speaker = { kind: 'output', output: 'speaker' } as const;
