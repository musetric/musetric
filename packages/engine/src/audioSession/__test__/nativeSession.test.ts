import { afterEach, describe, expect, it, vi } from 'vitest';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import { type EngineMicrophone } from '../engineAudioSession.js';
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
  microphone_access: true,
  prepare_input: { model: 'phone', builtInIds: [] },
  output_volume: { volume: 5, steps: 15 },
  set_output_volume: { volume: 5, steps: 15 },
};

const openApp = (userAgent: string) => {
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
    return Promise.resolve(answers[name]);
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
  const session = createEngineAudioSession(
    () => {
      throw new Error('The native engine has no context');
    },
    outputClock,
    () => undefined,
  );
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
      await session.checkMicrophoneAccess?.();
      await session.findNativeOutput?.('speakers');
      await session.prepareNativeInput?.();
      await session.readOutputVolume?.();
      await session.writeOutputVolume?.(5);
      const denial = session.readMicrophoneDenial(
        new Error('microphone-access-denied'),
      );
      expect(denial).toBeDefined();
      if (denial && session.canOpenMicrophoneSettings(denial)) {
        session.openMicrophoneSettings(denial);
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
});
