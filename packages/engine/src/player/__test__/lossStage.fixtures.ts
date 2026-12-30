import { type AudioDevice } from '@musetric/audio/recording';
import { afterEach, beforeEach, onTestFinished, vi } from 'vitest';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { createEngineCalibration } from '../../calibration/index.js';
import { createToldRoute } from '../../route/__test__/route.fixtures.js';
import { rate } from './player.fixtures.js';
import { createSeam, flush } from './seam.fixtures.js';

const quantaOfSeconds = (seconds: number) => Math.round((seconds * rate) / 128);
export const listSettleMs = 300;
export const readLimitMs = 1000;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const output = (deviceId: string, groupId = deviceId): AudioDevice => ({
  deviceId,
  groupId,
  kind: 'audiooutput',
  label: deviceId,
});

const microphone: AudioDevice = {
  ...output('microphone'),
  kind: 'audioinput',
};
const headphones = [
  microphone,
  output('default', 'headphones'),
  output('headphones'),
  output('speakers'),
];
export const speakersFirst = [
  output('default', 'speakers'),
  output('headphones'),
  output('speakers'),
];
export const headphonesGone = [
  output('default', 'speakers'),
  output('speakers'),
];
const outputs = [output('headphones'), output('speakers'), output('usb')];
export const without = (...lost: string[]): AudioDevice[] => [
  microphone,
  output('default', lost.includes('headphones') ? 'speakers' : 'headphones'),
  ...outputs.filter((device) => !lost.includes(device.deviceId)),
];

type Reset = (deviceId?: string) => Promise<void>;

export const openLossStage = async (engine = 'browser') => {
  let read = async () => Promise.resolve(headphones);
  const setDeviceId = vi.fn<Reset>(async () => Promise.resolve());
  const listeners = new Set<() => void>();
  const { listenRoute, tell } = createToldRoute();
  const seam = await createSeam({
    devices: {
      audioOutput: {
        supportsDeviceSelection: true,
        setDeviceId,
        listenRoute: engine === 'native' ? listenRoute : undefined,
      },
      audioSession: {
        enumerateDevices: async () => read(),
        subscribeDevices: (listener: () => void) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    },
  });
  onTestFinished(() => {
    seam.close();
  });
  createEngineCalibration({
    engine: engine === 'native' ? 'native' : 'browser',
    sampleRate: rate,
    route: seam.route,
    outputClock: seam.outputClock,
    audioSession: fake<EngineAudioSession>({}),
    store: seam.store,
    getPlayer: () => seam.player,
  });
  seam.route.start(seam.player.leaveRoute);
  await flush();
  return {
    ...seam,
    tell,
    chooseInput: seam.route.chooseInput,
    chooseOutput: seam.route.chooseOutput,
    lose: async () =>
      seam.player.holdForAnswer(async () => seam.route.answerBreak(Date.now())),
    readDevices: (next: () => Promise<AudioDevice[]>) => {
      read = next;
    },
    resetOutput: (next: Reset) => {
      setDeviceId.mockImplementation(next);
    },
    list: (devices: AudioDevice[]) => {
      read = async () => Promise.resolve(devices);
      for (const listener of listeners) {
        listener();
      }
    },
    pass: async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      await seam.run(quantaOfSeconds(0.2));
    },
    record: async () => {
      const recording = seam.player.record(1);
      await flush();
      seam.microphone.open();
      await recording;
      await seam.run(quantaOfSeconds(0.2));
    },
  };
};

export type LossStage = Awaited<ReturnType<typeof openLossStage>>;

export const fakeTimeAndStorage = () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.stubGlobal('localStorage', {
      getItem: () => undefined,
      setItem: () => undefined,
    });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
};
