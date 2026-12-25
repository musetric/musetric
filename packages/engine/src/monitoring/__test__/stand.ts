import { type AudioOutputKind } from '@musetric/audio/recording';
import { expect, vi } from 'vitest';
import {
  type EngineAudioSession,
  type NativePhone,
} from '../../audioSession/engineAudioSession.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createEngineMonitoring } from '../index.js';
import {
  type MonitoringBridge,
  type MonitoringChange,
  type MonitoringOpening,
} from '../protocol.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

type Plugged = {
  outputKind: AudioOutputKind;
  outputId?: string;
  inputId?: string;
};

export const openStand = (keptPercent?: string) => {
  const storage = new Map<string, string>();
  if (keptPercent !== undefined) {
    storage.set('musetric.monitoring.voicePercent', keptPercent);
  }
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const store = createStore(initialEngineState);
  const listeners = new Set<(change: MonitoringChange) => void>();
  const engineOpened = new Set<() => void>();
  const answers: PromiseWithResolvers<MonitoringOpening>[] = [];
  const calls: string[] = [];
  const phones: NativePhone[] = [];
  const corrections: (number | undefined)[] = [];
  const bridge: MonitoringBridge = {
    openMonitoring: async (deviceId, phone, opening, correction) => {
      calls.push(`open ${deviceId ?? 'default'} ${opening}`);
      phones.push(phone);
      corrections.push(correction);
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
    setMonitorReverb: async (reverb) => {
      calls.push(`reverb ${reverb.kind} ${reverb.percent}`);
      return Promise.resolve();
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
  const plug = (devices: Plugged) => {
    const { outputKind, outputId = 'output', inputId = 'input' } = devices;
    store.update((state) => {
      state.audioDevices = [
        { deviceId: inputId, groupId: '', kind: 'audioinput', label: inputId },
        {
          deviceId: outputId,
          groupId: '',
          kind: 'audiooutput',
          label: outputId,
          outputKind,
        },
      ];
    });
  };
  const reopenEngine = () => {
    for (const listener of engineOpened) {
      listener();
    }
  };
  return {
    store,
    monitoring,
    tell,
    answer,
    plug,
    reopenEngine,
    calls,
    phones,
    corrections,
    storage,
  };
};

export const heard = {
  kind: 'heard',
  deviceId: '7',
  delayMs: 14.2,
} satisfies MonitoringOpening;

export const speaker = { kind: 'output', output: 'speaker' } as const;
