import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import {
  createDesktopAudioSession,
  deviceListingLimitMs,
} from '../../audioSession/desktop.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import {
  createNativeBridge,
  type NativeBridge,
  type NativeEvent,
  readNativeEvent,
} from '../bridge.js';
import { createNativeEngineAudioSession } from '../microphone.js';

const unpreviewed = { onCaptured: () => undefined };

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const systemPreparing = (...waits: (() => Promise<void>)[]) => {
  const prepareNativeInput = async () => {
    await waits.shift()?.();
    return { model: 'phone', builtInIds: [] };
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return { prepareNativeInput } as unknown as EngineAudioSession;
};

const system = systemPreparing();

const waiting = (milliseconds: number) => async () =>
  new Promise<void>((done) => {
    setTimeout(done, milliseconds);
  });

type Asked = { microphone?: number };

const openApp = (listings: Promise<unknown>[] = []) => {
  let given = 0;
  let heard: number | undefined = undefined;
  const arrivals = [1, 2, 3].map(() => Promise.withResolvers<void>());
  let asked = 0;
  const closes: number[] = [];
  const answered: string[] = [];
  const invoke = async (command: string, args?: Asked) => {
    if (command === 'plugin:engine|open_microphone') {
      arrivals[asked]?.resolve();
      asked += 1;
    }
    await new Promise((done) => {
      setTimeout(done, 10);
    });
    answered.push(command);
    if (command === 'plugin:microphone|devices') {
      return listings.shift() ?? { inputs: [], outputs: [] };
    }
    if (command === 'plugin:engine|open_microphone') {
      given += 1;
      heard = given;
      return {
        microphone: given,
        deviceId: String(given),
        latencyFrames: 4800,
      };
    }
    if (command === 'plugin:engine|close_microphone') {
      const named = args?.microphone;
      if (named === undefined) {
        throw new Error(
          'invalid args `microphone` for command `close_microphone`: command close_microphone missing required key microphone',
        );
      }
      closes.push(named);
      if (named === heard) {
        heard = undefined;
      }
    }
    return undefined;
  };
  vi.stubGlobal('window', {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 },
  });
  return {
    heard: () => heard,
    asked: async (count: number) => arrivals[count - 1]?.promise,
    closes,
    answered,
  };
};

type Told =
  | { type: 'roundTrip'; microphone: number; latencyFrames: number }
  | { type: 'microphoneLost'; microphone: number; reason: string };

const openMicrophoneTold = async (told: Told[]) => {
  const listeners = new Set<(event: NativeEvent) => void>();
  const tell = (message: Told) => {
    const event = readNativeEvent(message);
    for (const listener of listeners) {
      listener(event);
    }
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const bridge = {
    listenHeard: () => () => undefined,
    listenEngineOpened: () => () => undefined,
    listen: (listener: (event: NativeEvent) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    openMicrophone: async () => {
      told.forEach(tell);
      return Promise.resolve({
        microphone: 2,
        deviceId: '7',
        latencyFrames: 4800,
      });
    },
  } as unknown as NativeBridge;
  const audioSession = createNativeEngineAudioSession(
    system,
    bridge,
    48_000,
    unpreviewed,
  );
  return { microphone: await audioSession.openMicrophone({}), tell };
};

describe('a microphone of the native engine', () => {
  it('closes only itself when a newer one opened before its close', async () => {
    const app = openApp();
    const audioSession = createNativeEngineAudioSession(
      system,
      createNativeBridge(),
      48_000,
      unpreviewed,
    );

    const preview = await audioSession.openMicrophone({});
    const take = audioSession.openMicrophone({});
    await app.asked(2);
    audioSession.closeMicrophone(preview);
    await take;

    await vi.waitFor(() => {
      expect(app.closes).toHaveLength(1);
    });
    expect(app.answered).toEqual([
      'plugin:engine|open_microphone',
      'plugin:engine|open_microphone',
      'plugin:engine|close_microphone',
    ]);
    expect(app.closes).toEqual([1]);
    expect(app.heard()).toBe(2);
  });

  it('opens in the order it was asked when the first prepares longer', async () => {
    const app = openApp();
    const audioSession = createNativeEngineAudioSession(
      systemPreparing(waiting(30)),
      createNativeBridge(),
      48_000,
      unpreviewed,
    );

    const preview = audioSession.openMicrophone({});
    const take = audioSession.openMicrophone({});
    audioSession.closeMicrophone(await preview);
    const heardByTake = Number((await take).getSettings().deviceId);

    await vi.waitFor(() => {
      expect(app.closes).toHaveLength(1);
    });
    expect(app.heard()).toBe(heardByTake);
  });

  it('opens after an opening that failed', async () => {
    const app = openApp();
    const audioSession = createNativeEngineAudioSession(
      systemPreparing(async () =>
        Promise.reject(new Error('the devices are not listed')),
      ),
      createNativeBridge(),
      48_000,
      unpreviewed,
    );

    const failed = audioSession.openMicrophone({});
    const next = audioSession.openMicrophone({});

    await expect(failed).rejects.toThrow('the devices are not listed');
    await next;
    expect(app.heard()).toBe(1);
  });

  it('fails an opening whose devices the desktop does not list in time, and opens the next', async () => {
    vi.useFakeTimers();
    const app = openApp([new Promise(() => undefined)]);
    vi.stubGlobal('navigator', {
      userAgent: 'Windows',
      maxTouchPoints: 0,
      mediaDevices: {
        enumerateDevices: async () => Promise.resolve([]),
        addEventListener: () => undefined,
      },
    });
    const desktop = createDesktopAudioSession(
      () => {
        throw new Error('The test plays nothing');
      },
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
      {} as unknown as EngineOutputClock,
      { onCaptured: () => undefined },
    );
    const audioSession = createNativeEngineAudioSession(
      desktop,
      createNativeBridge(),
      48_000,
      unpreviewed,
    );

    const hung = audioSession.openMicrophone({});
    const next = audioSession.openMicrophone({});
    const failed = expect(hung).rejects.toThrow(
      `The system did not list its devices in ${deviceListingLimitMs} ms`,
    );
    await vi.advanceTimersByTimeAsync(deviceListingLimitMs + 100);

    await failed;
    await next;
    expect(app.heard()).toBe(1);
  });

  it('keeps a move of its round trip told before the engine answered the opening', async () => {
    const { microphone } = await openMicrophoneTold([
      { type: 'roundTrip', microphone: 2, latencyFrames: 12_000 },
    ]);

    expect(microphone.exactRoundTripLatency).toBeCloseTo(0.25);
  });

  it('leaves a move of the microphone before it to that one', async () => {
    const stale = {
      type: 'roundTrip' as const,
      microphone: 1,
      latencyFrames: 12_000,
    };
    const { microphone, tell } = await openMicrophoneTold([stale]);
    tell(stale);

    expect(microphone.exactRoundTripLatency).toBeCloseTo(0.1);
  });

  it('is lost when the engine lost it before it answered the opening', async () => {
    const { microphone } = await openMicrophoneTold([
      { type: 'microphoneLost', microphone: 1, reason: 'an older one' },
      { type: 'microphoneLost', microphone: 2, reason: 'it was unplugged' },
    ]);

    await expect(microphone.whenLost?.()).resolves.toBe('it was unplugged');
  });
});
