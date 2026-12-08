import { describe, expect, it, vi } from 'vitest';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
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

const openStand = () => {
  const store = createStore(initialEngineState);
  const listeners = new Set<(change: MonitoringChange) => void>();
  const answers: PromiseWithResolvers<MonitoringOpening>[] = [];
  const levels: number[] = [];
  const closes: number[] = [];
  const bridge: MonitoringBridge = {
    openMonitoring: async () => {
      const answer = Promise.withResolvers<MonitoringOpening>();
      answers.push(answer);
      return answer.promise;
    },
    closeMonitoring: async () => {
      closes.push(answers.length);
      return Promise.resolve();
    },
    setMonitorLevel: async (level) => {
      levels.push(level);
      return Promise.resolve();
    },
    setMonitorReverb: async () => Promise.resolve(),
    listenMonitoring: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const audioSession = fake<EngineAudioSession>({
    prepareNativeInput: async () =>
      Promise.resolve({ model: 'test', builtInIds: [] }),
    readMicrophoneDenial: () => undefined,
  });
  const monitoring = createEngineMonitoring({ store, audioSession, bridge });
  const tell = (change: MonitoringChange) => {
    for (const listener of listeners) {
      listener(change);
    }
  };
  const answer = async (opening: MonitoringOpening) => {
    await vi.waitFor(() => {
      expect(answers.length).toBeGreaterThan(0);
    });
    answers.at(-1)?.resolve(opening);
  };
  return { store, monitoring, tell, answer, levels, closes };
};

const heard: MonitoringOpening = {
  kind: 'heard',
  deviceId: '7',
  delayMs: 14.2,
};

describe('the voice in the headphones', () => {
  it('follows the voice muted, heard again and lost', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await stand.answer(heard);
    await opened;
    expect(stand.store.get().monitoring).toEqual({
      status: 'heard',
      delayMs: 14.2,
    });
    const refusal = { kind: 'output', output: 'speaker' } as const;
    stand.tell({ type: 'monitoring', muted: refusal });
    expect(stand.store.get().monitoring).toEqual({ status: 'muted', refusal });
    stand.tell({ type: 'monitoring', delayMs: 15.1 });
    expect(stand.store.get().monitoring).toEqual({
      status: 'heard',
      delayMs: 15.1,
    });
    stand.tell({ type: 'monitoringLost', reason: 'it broke' });
    expect(stand.store.get().monitoring).toEqual({ status: 'lost' });
  });

  it('keeps a change told before the answer of its opening', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    const refusal = { kind: 'untimed' } as const;
    await vi.waitFor(() => {
      expect(stand.store.get().monitoring.status).toBe('opening');
    });
    stand.tell({ type: 'monitoring', muted: refusal });
    await stand.answer(heard);
    await opened;
    expect(stand.store.get().monitoring).toEqual({ status: 'muted', refusal });
  });

  it('forgets an answer that came after it was closed', async () => {
    const stand = openStand();
    const opened = stand.monitoring.open();
    await vi.waitFor(() => {
      expect(stand.levels).toHaveLength(1);
    });
    stand.monitoring.close();
    await stand.answer(heard);
    await opened;
    expect(stand.store.get().monitoring).toEqual({ status: 'off' });
    expect(stand.closes).toHaveLength(1);
  });

  it('silences the voice while a calibration runs', async () => {
    const stand = openStand();
    stand.monitoring.setLevel(0.8);
    stand.store.update((state) => {
      state.calibrating = true;
    });
    stand.monitoring.setLevel(0.6);
    stand.store.update((state) => {
      state.calibrating = false;
    });
    await vi.waitFor(() => {
      expect(stand.levels).toEqual([0.8, 0, 0.6]);
    });
  });
});
