import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { resolvePreferredMicrophone } from '../../player/microphone.js';
import { createNativeBridge, readNativeEvent } from '../bridge.js';
import { createNativeEngineAudioSession } from '../microphone.js';

const unpreviewed = () => undefined;

const asJson = (words: (number | string)[]): unknown =>
  JSON.parse(JSON.stringify({ type: 'events', words }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const measuredGains = (freshSnapshot?: unknown) => {
  const gains: unknown[] = [];
  const answers = new Map<string, unknown>([
    ['plugin:engine|open', { output: 'fake', awaitsHeadphones: true }],
    ['plugin:engine|clock', 0],
    [
      'plugin:engine|measure',
      {
        output: 'fake',
        underruns: 0,
        allocations: 0,
        callbackTimes: [],
        takeFramesSent: 0,
        inputLostFrames: 0,
        inputOverruns: 0,
        ...(freshSnapshot === undefined ? {} : { freshSnapshot }),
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
  return gains;
};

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
      unpreviewed,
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

  it('tells whether the engine awaits headphones once it is open', async () => {
    measuredGains();
    const bridge = createNativeBridge();
    expect(bridge.awaitsHeadphones()).toBe(false);
    await bridge.open();
    expect(bridge.awaitsHeadphones()).toBe(true);
  });

  it('answers the engine and opens the microphone beside a command on its way', async () => {
    const arrived: string[] = [];
    const listeners: ((message: unknown) => void)[] = [];
    let mounted: () => void = () => undefined;
    const answers = new Map<string, unknown>([
      ['plugin:engine|open', { output: 'fake', awaitsHeadphones: true }],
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

  it('opens the engine of a measure build at full gain, whatever the page before left', async () => {
    vi.stubEnv('frontendMeasure', 'true');
    const gains = measuredGains();
    await createNativeBridge().measure(0.000_001, false);
    gains.length = 0;

    await createNativeBridge().open();

    expect(gains).toEqual([{ gain: 1, fault: false }]);
  });

  it.each([
    [undefined, false],
    [true, true],
    [false, false],
  ] as const)(
    'reads the snapshot capability from the existing Measure startup response',
    async (provided, expected) => {
      vi.stubEnv('frontendMeasure', 'true');
      const gains = measuredGains(provided);
      const bridge = createNativeBridge();
      expect(bridge.freshSnapshot()).toBeUndefined();
      await bridge.open();
      expect(bridge.freshSnapshot()).toBe(expected);
      expect(gains).toEqual([{ gain: 1, fault: false }]);
    },
  );

  it('rejects a malformed snapshot capability without another measure request', async () => {
    vi.stubEnv('frontendMeasure', 'true');
    const gains = measuredGains('true');
    const bridge = createNativeBridge();
    await expect(bridge.open()).rejects.toThrow();
    expect(bridge.freshSnapshot()).toBeUndefined();
    expect(gains).toEqual([{ gain: 1, fault: false }]);
  });

  it('does not request Measure or expose the capability in a non-Measure build', async () => {
    vi.stubEnv('frontendMeasure', 'false');
    const gains = measuredGains();
    const bridge = createNativeBridge();
    await bridge.open();
    expect(bridge.freshSnapshot()).toBeUndefined();
    expect(gains).toEqual([]);
  });
});
