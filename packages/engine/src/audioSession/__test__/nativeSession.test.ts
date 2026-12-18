import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import { openKnownMicrophone } from '../../player/microphone.js';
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
  output_volume: { volume: 5, steps: 15 },
  set_output_volume: { volume: 5, steps: 15 },
};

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
  const invoke = async (command: string) => {
    const name = command.replace('plugin:engine|', '');
    asked.push(name);
    return Promise.resolve(name === 'audio_devices' ? devices : answers[name]);
  };
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0, mediaDevices });
  vi.stubGlobal('window', {
    musetricNativeEngine: true,
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 0 },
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
  return { session, touched, asked };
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
      await session.readOutputVolume?.();
      await session.writeOutputVolume?.(5);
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
