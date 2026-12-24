import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import { openKnownMicrophone } from '../../player/microphone.js';
import { type EngineOutputVolume } from '../../state.js';
import {
  type EngineMicrophone,
  type EngineMicrophoneRequest,
} from '../engineAudioSession.js';
import { createEngineAudioSession } from '../index.js';

const microphone: EngineMicrophone = {
  getSettings: () => ({}),
  getMeasuredInputLatency: () => undefined,
  whenInputLatencyMeasured: async () => Promise.resolve(),
  createSource: () => {
    throw new Error('The page never hears the microphone');
  },
};

const answers: Record<string, unknown> = {
  audio_devices: {
    inputs: [{ id: 'microphone', label: 'Microphone' }],
    defaultInput: 'microphone',
    outputs: [{ id: 'speakers', label: 'Speakers' }],
    defaultOutput: 'speakers',
  },
  microphone_access: 'allowed',
  ask_microphone: 'allowed',
  prepare_input: { model: 'phone', builtInIds: [] },
  set_output_volume: { volume: 0.6, steps: 15 },
};

type Callback = (raw: unknown) => void;

type InvokeArgs = { onChange?: { id: number } };

const openApp = (userAgent: string, devices = answers.audio_devices) => {
  const touched: PropertyKey[] = [];
  const mediaDevices = new Proxy(
    {},
    {
      get: (_target, name) => {
        touched.push(name);
        return () => {
          throw new Error(`The page asked the web view: ${String(name)}`);
        };
      },
    },
  );
  const asked: string[] = [];
  const callbacks: Callback[] = [];
  const channels = new Map<string, number>();
  const invoke = async (command: string, args?: InvokeArgs) => {
    const name = command.replace('plugin:engine|', '');
    asked.push(name);
    if (args?.onChange) {
      channels.set(name, args.onChange.id);
    }
    return Promise.resolve(name === 'audio_devices' ? devices : answers[name]);
  };
  const transformCallback = (callback: Callback) =>
    callbacks.push(callback) - 1;
  const send = (name: string, index: number, message: unknown) => {
    const id = channels.get(name);
    if (id === undefined) {
      throw new Error(`Nothing watches ${name}`);
    }
    callbacks[id]?.({ index, message });
  };
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0, mediaDevices });
  vi.stubGlobal('window', {
    musetricNativeEngine: true,
    __TAURI_INTERNALS__: { invoke, transformCallback },
    location: { assign: () => undefined },
    setTimeout,
    clearTimeout,
  });
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const outputClock = {
    keepRunning: () => () => undefined,
    wake: async () => Promise.resolve(),
  } as unknown as EngineOutputClock;
  const session = createEngineAudioSession({
    getContext: () => {
      throw new Error('The native engine has no context');
    },
    outputClock,
    onCaptured: () => undefined,
    onPreparing: () => undefined,
  });
  return { session, touched, asked, send };
};

describe('the devices with the native engine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ['Windows', 'Windows NT 10.0'],
    ['a Mac', 'Macintosh'],
    ['a phone', 'Android'],
  ])(
    'come from the app and never from the web view on %s',
    async (_, agent) => {
      const { session, touched, asked } = openApp(agent);

      await expect(session.openMicrophone({})).rejects.toThrow('native engine');
      const devices = await session.enumerateDevices();
      session.subscribeDevices(() => undefined)();
      session.closeMicrophone(microphone);
      await session.readMicrophoneAccess();
      await session.askMicrophoneAccess({});
      session.subscribeMicrophoneAccess(() => undefined)();
      await session.findNativeOutput?.('speakers');
      await session.prepareNativeInput?.();
      session.subscribeOutputVolume?.(() => undefined)();
      await session.writeOutputVolume?.(0.6);
      const blocker = session.readMicrophoneRefusal(
        new Error('microphone-access-denied'),
      );
      expect(blocker).toBeDefined();
      if (blocker && session.canOpenMicrophoneSettings(blocker)) {
        session.openMicrophoneSettings(blocker);
      }

      expect(devices.map((device) => device.deviceId)).toEqual([
        'default',
        'microphone',
        'default',
        'speakers',
      ]);
      expect(asked).toContain('watch_devices');
      expect(asked).toContain('audio_devices');
      expect(touched).toEqual([]);
    },
  );

  it('tell the kind of the output that sounds, by its id and by default', async () => {
    const { session } = openApp('Android', {
      inputs: [],
      outputs: [
        { id: '2', label: 'Speaker', outputKind: 'speaker' },
        { id: '7', label: 'Wired headset', outputKind: 'wired' },
      ],
      defaultOutput: '7',
    });
    const devices = await session.enumerateDevices();
    expect(
      devices.map((device) => [device.deviceId, device.outputKind]),
    ).toEqual([
      ['default', 'wired'],
      ['2', 'speaker'],
      ['7', 'wired'],
    ]);
  });

  it('shows the volume the moment the system changes it, without asking again', async () => {
    const { session, asked, send } = openApp('Android');
    const shown: EngineOutputVolume[] = [];
    const stop = session.subscribeOutputVolume?.((volume) => {
      shown.push(volume);
    });

    send('watch_output_volume', 0, {
      volume: 0.4,
      steps: 15,
      nanos: 7,
      levels: [],
    });
    send('watch_output_volume', 1, {
      volume: 0.2,
      steps: 15,
      nanos: 9,
      levels: [],
    });
    const later: EngineOutputVolume[] = [];
    session.subscribeOutputVolume?.((volume) => {
      later.push(volume);
    });
    await session.writeOutputVolume?.(0.6);
    stop?.();
    send('watch_output_volume', 2, {
      volume: 0.8,
      steps: 15,
      nanos: 11,
      levels: [],
    });

    expect(shown).toEqual([
      { volume: 0.4, steps: 15 },
      { volume: 0.2, steps: 15 },
      { volume: 0.6, steps: 15 },
    ]);
    expect(later).toEqual([
      { volume: 0.2, steps: 15 },
      { volume: 0.6, steps: 15 },
      { volume: 0.8, steps: 15 },
    ]);
    expect(asked.filter((name) => name === 'watch_output_volume')).toHaveLength(
      1,
    );
  });

  const bluetooth = {
    id: 'bluetooth',
    label: 'Headphones (Bluetooth)',
    sourceKind: 'bluetooth',
  };
  const virtual = { id: 'virtual', label: 'Virtual', sourceKind: 'virtual' };
  const laptop = { id: 'laptop', label: 'Laptop', sourceKind: 'builtIn' };
  const usb = { id: 'usb', label: 'Interface', sourceKind: 'unknown' };
  const phone = {
    id: 'phone',
    label: 'iPhone Microphone',
    sourceKind: 'unknown',
  };
  const headset = {
    id: 'headset',
    label: 'USB Headset',
    sourceKind: 'unknown',
  };
  const named = { id: 'named', label: 'Microphone (Audio)' };
  const line = { id: 'line', label: 'Line' };

  it.each([
    [
      'a virtual input that is the default',
      [laptop, virtual],
      virtual,
      virtual,
    ],
    [
      'the built-in one before all others',
      [bluetooth, virtual, usb, laptop],
      bluetooth,
      laptop,
    ],
    [
      'the built-in one before the one of a phone',
      [bluetooth, phone, laptop],
      bluetooth,
      laptop,
    ],
    [
      'the built-in one before a headset',
      [headset, virtual, laptop],
      headset,
      laptop,
    ],
    [
      'a real one before a virtual one',
      [bluetooth, virtual, usb],
      bluetooth,
      usb,
    ],
    [
      'the headphones before a virtual one',
      [virtual, bluetooth],
      bluetooth,
      bluetooth,
    ],
    [
      'the one that its name calls a microphone',
      [line, bluetooth, named],
      bluetooth,
      named,
    ],
  ])(
    'take %s when none is chosen',
    async (_, inputs, systemDefault, expected) => {
      const { session } = openApp('Macintosh', {
        inputs,
        defaultInput: systemDefault.id,
        outputs: [],
      });
      const opened: (string | undefined)[] = [];
      const openMicrophone = async (request: EngineMicrophoneRequest) => {
        opened.push(request.deviceId);
        return Promise.resolve(microphone);
      };

      await openKnownMicrophone({ ...session, openMicrophone }, undefined);

      expect(opened).toEqual([expected.id]);
    },
  );
});
