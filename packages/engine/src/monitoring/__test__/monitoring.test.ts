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
  const engineOpened = new Set<() => void>();
  const answers: PromiseWithResolvers<MonitoringOpening>[] = [];
  const calls: string[] = [];
  const bridge: MonitoringBridge = {
    openMonitoring: async (deviceId, opening) => {
      calls.push(`open ${deviceId ?? 'default'} ${opening}`);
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
      Promise.resolve({ model: 'test', builtInIds: [] }),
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
  return { store, monitoring, tell, answer, reopenEngine, calls };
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
