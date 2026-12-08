import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { resolvePreferredMicrophone } from '../../player/microphone.js';
import {
  createNativeBridge,
  type NativeBridge,
  nativeEngineChosen,
  type NativeEvent,
  readNativeEvent,
} from '../bridge.js';
import { createNativeEngineAudioSession } from '../microphone.js';

const asJson = (words: (number | string)[]): unknown =>
  JSON.parse(JSON.stringify({ type: 'events', words }));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the engine of the page', () => {
  it('is the native one only where the app marks the page', () => {
    const tauri = { isTauri: true, __TAURI_INTERNALS__: { plugins: {} } };
    vi.stubGlobal('window', tauri);
    expect(nativeEngineChosen()).toBe(false);
    vi.stubGlobal('window', { ...tauri, musetricNativeEngine: true });
    expect(nativeEngineChosen()).toBe(true);
  });
});

describe('the events of the native engine on the page', () => {
  it('gives back the words that travel by name', () => {
    const event = readNativeEvent(
      asJson([3, 'Infinity', 1.5, '-Infinity', 'NaN', 0]),
    );
    expect(event.type).toBe('events');
    if (event.type !== 'events') {
      return;
    }
    expect(event.words.slice(0, 4)).toEqual([
      3,
      Number.POSITIVE_INFINITY,
      1.5,
      Number.NEGATIVE_INFINITY,
    ]);
    expect(Number.isNaN(event.words[4])).toBe(true);
    expect(event.words[5]).toBe(0);
  });

  it('fails the engine with a batch it cannot read', () => {
    const event = readNativeEvent(
      JSON.parse(JSON.stringify({ type: 'events', words: [1, 'loud', 2] })),
    );
    expect(event.type).toBe('failed');
    if (event.type === 'failed') {
      expect(event.reason).toMatch(/could not read/u);
    }
  });
});

describe('what the page sends the native engine', () => {
  it('arrives in the order sent, however long each takes on the way', async () => {
    const arrived: string[] = [];
    const waysMs = new Map([
      ['plugin:engine|mount', 20],
      ['plugin:engine|command', 1],
    ]);
    const invoke = async (command: string) => {
      await new Promise((done) => {
        setTimeout(done, waysMs.get(command));
      });
      arrived.push(command);
      if (command === 'plugin:engine|mount') {
        throw new Error('refused');
      }
    };
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
    const bridge = createNativeBridge();

    const mounted = bridge.mount({
      projectId: 1,
      frameCount: 0,
      stems: [],
      takes: [],
      residentPageLimit: 0,
    });
    const played = bridge.command([0]);

    await expect(mounted).rejects.toThrow('refused');
    await played;
    expect(arrived).toEqual(['plugin:engine|mount', 'plugin:engine|command']);
  });

  it('opens the preferred microphone only once the one before it is closed', async () => {
    const arrived: string[] = [];
    const granted = ['7', '3'];
    const waysMs = new Map([
      ['plugin:engine|close_microphone', 20],
      ['plugin:engine|open_microphone', 1],
    ]);
    const invoke = async (command: string) => {
      arrived.push(`${command} asked`);
      await new Promise((done) => {
        setTimeout(done, waysMs.get(command));
      });
      arrived.push(`${command} answered`);
      return command === 'plugin:engine|open_microphone'
        ? { microphone: 1, deviceId: granted.shift(), latencyFrames: 4800 }
        : undefined;
    };
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    const system = {
      prepareNativeInput: async () =>
        Promise.resolve({ model: 'phone', builtInIds: [] }),
    } as unknown as EngineAudioSession;
    const audioSession = createNativeEngineAudioSession(
      system,
      createNativeBridge(),
      48_000,
    );
    const microphone = await audioSession.openMicrophone({});
    arrived.length = 0;

    const preferred = await resolvePreferredMicrophone({
      audioSession,
      microphone,
      devices: [
        {
          deviceId: '3',
          groupId: 'g',
          kind: 'audioinput',
          label: 'Microphone',
        },
      ],
    });

    expect(preferred.getSettings()).toEqual({ deviceId: '3' });
    expect(arrived).toEqual([
      'plugin:engine|close_microphone asked',
      'plugin:engine|close_microphone answered',
      'plugin:engine|open_microphone asked',
      'plugin:engine|open_microphone answered',
    ]);
  });

  it('opens the microphone by the id of the system and names it by the page', async () => {
    const arrived: unknown[] = [];
    const invoke = async (command: string, args?: unknown) => {
      arrived.push([command, args]);
      return Promise.resolve({
        microphone: 1,
        deviceId: 'system-mic',
        latencyFrames: 4800,
      });
    };
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    const system = {
      prepareNativeInput: async () =>
        Promise.resolve({
          model: '',
          builtInIds: [],
          ids: {
            toNative: (pageId: string | undefined) => `system-${pageId}`,
            toPage: (nativeId: string) => nativeId.replace('system-', ''),
          },
        }),
    } as unknown as EngineAudioSession;
    const audioSession = createNativeEngineAudioSession(
      system,
      createNativeBridge(),
      48_000,
    );

    const microphone = await audioSession.openMicrophone({ deviceId: 'mic' });

    expect(microphone.getSettings()).toEqual({ deviceId: 'mic' });
    expect(arrived).toEqual([
      [
        'plugin:engine|open_microphone',
        { deviceId: 'system-mic', phone: { model: '', builtInIds: [] } },
      ],
    ]);
  });

  it('reads the sound of a try and names the tries to keep', async () => {
    const arrived: unknown[] = [];
    const sung = new Float32Array([0.25, -0.5]);
    const invoke = async (command: string, args?: unknown) => {
      arrived.push([command, args]);
      return Promise.resolve(
        command === 'plugin:engine|read_loop_try' ? sung.buffer : undefined,
      );
    };
    vi.stubGlobal('window', { __TAURI_INTERNALS__: { invoke } });
    const bridge = createNativeBridge();
    await bridge.startLoopTry([1, 2], 5, 'first');
    expect(await bridge.readLoopTry('first')).toEqual(sung);
    await bridge.keepLoopTries(['first']);
    expect(arrived).toEqual([
      [
        'plugin:engine|start_loop_try',
        { words: [1, 2], projectId: 5, takeId: 'first' },
      ],
      ['plugin:engine|read_loop_try', { takeId: 'first' }],
      ['plugin:engine|keep_loop_tries', { takeIds: ['first'] }],
    ]);
  });

  it('answers the engine and opens the microphone beside a command on its way', async () => {
    const arrived: string[] = [];
    const listeners: ((message: unknown) => void)[] = [];
    let mounted: () => void = () => undefined;
    const answers = new Map<string, unknown>([
      ['plugin:engine|open', { output: 'fake' }],
      ['plugin:engine|clock', 0],
      [
        'plugin:engine|open_microphone',
        { microphone: 1, deviceId: '7', latencyFrames: 4800 },
      ],
    ]);
    const invoke = async (command: string, args?: unknown) => {
      if (command === 'plugin:engine|mount') {
        await new Promise<void>((done) => {
          mounted = done;
        });
      }
      arrived.push(`${command} ${JSON.stringify(args)}`);
      return answers.get(command);
    };
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: {
        invoke,
        transformCallback: (listener: (message: unknown) => void) => {
          listeners.push(listener);
          return 1;
        },
      },
    });
    const bridge = createNativeBridge();
    const heard: string[] = [];
    bridge.listen((event) => {
      heard.push(event.type);
    });
    await bridge.open();
    const mounting = bridge.mount({
      projectId: 1,
      frameCount: 0,
      stems: [],
      takes: [],
      residentPageLimit: 0,
    });
    arrived.length = 0;

    const phone = { model: 'any phone', builtInIds: ['7'] };
    const opened = await bridge.openMicrophone(undefined, phone);
    for (const listener of listeners) {
      listener({ index: 0, message: { type: 'ask', number: 3 } });
    }
    await Promise.resolve();

    expect(opened).toEqual({
      microphone: 1,
      deviceId: '7',
      latencyFrames: 4800,
    });
    expect(arrived).toEqual([
      `plugin:engine|open_microphone ${JSON.stringify({ phone })}`,
      'plugin:engine|answer {"number":3}',
    ]);
    expect(heard).toEqual([]);
    mounted();
    await mounting;
  });

  it('gives an engine opened again the gain of a measure build', async () => {
    const gains: unknown[] = [];
    const answers = new Map<string, unknown>([
      ['plugin:engine|open', { output: 'fake' }],
      ['plugin:engine|clock', 0],
      [
        'plugin:engine|measure',
        {
          output: 'fake',
          underruns: 0,
          allocations: 0,
          callbackTimes: [],
          takeFramesSent: 0,
        },
      ],
    ]);
    const invoke = async (command: string, args?: unknown) => {
      if (command === 'plugin:engine|measure') {
        gains.push(args);
      }
      return Promise.resolve(answers.get(command));
    };
    vi.stubGlobal('window', {
      __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 },
    });
    const bridge = createNativeBridge();
    await bridge.open();
    expect(gains).toEqual([]);
    await bridge.measure(0.000_001, false);
    await bridge.measure(undefined, true);
    gains.length = 0;

    await bridge.close();
    await bridge.open();

    expect(gains).toEqual([{ gain: 0.000_001, fault: false }]);
  });
});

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
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const system = {
    prepareNativeInput: async () =>
      Promise.resolve({ model: 'phone', builtInIds: [] }),
  } as unknown as EngineAudioSession;
  const audioSession = createNativeEngineAudioSession(system, bridge, 48_000);
  return { microphone: await audioSession.openMicrophone({}), tell };
};

describe('a microphone of the native engine', () => {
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
