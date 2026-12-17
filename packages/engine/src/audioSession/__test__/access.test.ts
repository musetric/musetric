import { describe, expect, it } from 'vitest';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createEngineMicrophoneAccess } from '../access.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
  microphoneAccessDenied,
} from '../engineAudioSession.js';

const noop = (): void => undefined;

type System = {
  reads: boolean;
  given: boolean;
};

const openAccess = (system: System) => {
  let openings = 0;
  let closings = 0;
  const microphone: EngineMicrophone = {
    getSettings: () => ({}),
    getMeasuredInputLatency: () => undefined,
    whenInputLatencyMeasured: async () => Promise.resolve(),
    createSource: () => {
      throw new Error('The check never hears the microphone');
    },
  };
  const audioSession: EngineAudioSession = {
    openMicrophone: async () => {
      openings += 1;
      return system.given
        ? Promise.resolve(microphone)
        : Promise.reject(new Error(microphoneAccessDenied));
    },
    closeMicrophone: () => {
      closings += 1;
    },
    enumerateDevices: async () => Promise.resolve([]),
    subscribeDevices: () => noop,
    ...(system.reads && {
      checkMicrophoneAccess: async () => Promise.resolve(system.given),
    }),
    readMicrophoneDenial: (error) =>
      error instanceof Error && error.message === microphoneAccessDenied
        ? 'system'
        : undefined,
    canOpenMicrophoneSettings: () => true,
    openMicrophoneSettings: noop,
  };
  const store = createStore(initialEngineState);
  const access = createEngineMicrophoneAccess({ store, audioSession });
  const settled = (request: Promise<boolean>) => {
    const answer: { value?: boolean } = {};
    void request.then((value) => {
      answer.value = value;
    });
    return answer;
  };
  return {
    access,
    store,
    settled,
    openings: () => openings,
    closings: () => closings,
  };
};

const nextTask = async () =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

describe('the microphone access a calibration asks for', () => {
  it.each([
    ['reads it', true],
    ['learns it only on a try', false],
  ])(
    'opens only the box while the system blocks it where the session %s, and goes on once access is back',
    async (_, reads) => {
      const system = { reads, given: false };
      const { access, store, settled } = openAccess(system);

      const answer = settled(access.request());
      await nextTask();

      expect(answer.value).toBeUndefined();
      expect(store.get().microphoneDenial).toBe('system');
      expect(store.get().microphoneDenialOpen).toBe(true);

      system.given = true;
      await access.recheck();
      await nextTask();

      expect(answer.value).toBe(true);
      expect(store.get().microphoneDenial).toBeUndefined();
    },
  );

  it('goes no further when the box of a blocked microphone is left', async () => {
    const { access, store, settled } = openAccess({
      reads: true,
      given: false,
    });

    const answer = settled(access.request());
    await nextTask();
    access.dismiss();
    await nextTask();

    expect(answer.value).toBe(false);
    expect(store.get().microphoneDenial).toBe('system');
  });

  it.each([
    ['reads it', true, 0, 0],
    ['learns it only on a try', false, 1, 1],
  ])(
    'leaves no microphone open when access is given and the session %s',
    async (_, reads, openings, closings) => {
      const opened = openAccess({ reads, given: true });

      await expect(opened.access.request()).resolves.toBe(true);

      expect(opened.openings()).toBe(openings);
      expect(opened.closings()).toBe(closings);
      expect(opened.store.get().microphoneDenialOpen).toBe(false);
    },
  );
});
