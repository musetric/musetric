import { type AudioDevice } from '@musetric/audio/recording';
import { expect, vi } from 'vitest';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../../audioSession/engineAudioSession.js';
import { createStore, type ReadonlyStore } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type EnginePlayer } from '../../player/index.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { type CalibrationAudio, type CalibrationHandlers } from '../audio.js';
import { createEngineCalibration } from '../index.js';
import { recordingLatencyCalibrationClickCount } from '../schedule.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const latencyKey = 'musetric.calibration.latencyByDevicePair';

export const tick = async () =>
  new Promise((done) => {
    setTimeout(done, 0);
  });

export const until = async (
  what: string,
  holds: () => boolean,
): Promise<void> => {
  for (let ticks = 0; ticks <= 100; ticks += 1) {
    if (holds()) {
      return;
    }
    await tick();
  }
  throw new Error(`${what} never came`);
};

const output = (deviceId: string, groupId: string): AudioDevice => ({
  deviceId,
  groupId,
  kind: 'audiooutput',
  label: deviceId === 'default' ? 'Default' : deviceId,
});

export const createStage = (
  wake = async () => Promise.resolve(),
  whenAnswered = async () => Promise.resolve(),
) => {
  let lost = Promise.withResolvers<string>();
  const microphone: EngineMicrophone = {
    getSettings: () => ({ deviceId: 'microphone' }),
    getMeasuredInputLatency: () => undefined,
    whenInputLatencyMeasured: async () => Promise.resolve(),
    exactRoundTripLatency: 0.18,
    whenLost: async () => lost.promise,
    createSource: () => {
      throw new Error('The calibration of the test hears no audio');
    },
  };
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  let defaultOutput = 'speakers';
  const listeners = new Set<() => void>();
  const devices = (): AudioDevice[] => [
    {
      deviceId: 'microphone',
      groupId: 'microphone',
      kind: 'audioinput',
      label: 'microphone',
    },
    output('default', defaultOutput),
    output('speakers', 'speakers'),
    output('headphones', 'headphones'),
  ];
  let handlers: CalibrationHandlers | undefined = undefined;
  let released = false;
  const startRound = vi.fn(async () =>
    Promise.resolve({ release: () => undefined }),
  );
  const audio: CalibrationAudio = {
    watchLevel: () => () => undefined,
    start: async (start) => {
      ({ handlers } = start);
      return Promise.resolve({
        plan: { clickCount: recordingLatencyCalibrationClickCount, seconds: 5 },
        release: () => {
          released = true;
          handlers = undefined;
        },
      });
    },
    startRound,
  };
  const store = createStore(initialEngineState);
  const route = createStageRoute({
    store,
    audioOutput: { supportsDeviceSelection: true },
    audioSession: {
      enumerateDevices: async () => Promise.resolve(devices()),
      subscribeDevices: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  const calibration = createEngineCalibration({
    engine: 'browser',
    sampleRate: 48_000,
    audio,
    route,
    outputClock: fake<EngineOutputClock>({
      wake,
      whenSettled: async () => Promise.resolve(),
    }),
    audioSession: fake<EngineAudioSession>({
      openMicrophone: async () => {
        await whenAnswered();
        lost = Promise.withResolvers<string>();
        return microphone;
      },
      closeMicrophone: () => undefined,
      readMicrophoneRefusal: () => undefined,
    }),
    store,
    getPlayer: () =>
      fake<EnginePlayer>({
        sendLatency: () => undefined,
        stop: async () => Promise.resolve(),
      }),
  });
  route.start(async () => Promise.resolve());
  const open = async () => {
    calibration.openPreview();
    await until('the preview', () => store.get().inputLatencyFrameCount > 0);
  };
  return {
    store,
    open,
    openPreview: calibration.openPreview,
    start: calibration.calibrate,
    playClicks: calibration.playClicks,
    startRound,
    stop: calibration.stop,
    clicks: () => handlers !== undefined,
    calibrate: async () => {
      await open();
      const calibrated = calibration.calibrate();
      await until('the clicks', () => handlers !== undefined);
      return { calibrated };
    },
    lose: () => {
      lost.resolve('the headphones were turned off');
    },
    moveRoundTrip: () => {
      microphone.exactRoundTripLatency = 0.35;
    },
    switchOutput: (deviceId: string, told: boolean) => {
      defaultOutput = deviceId;
      if (told) {
        for (const listener of listeners) {
          listener();
        }
      }
    },
    finish: () => {
      handlers?.done({
        verdicts: ['clear'],
        outcome: {
          kind: 'measured',
          latencyFrameCount: 9_600,
          measuredLatencyFrameCounts: [9_600],
        },
      });
    },
    fail: () => {
      handlers?.failed({ message: 'the stream was opened again' });
    },
    released: () => released,
    saved: () => Object.keys(JSON.parse(storage.get(latencyKey) ?? '{}')),
  };
};

export const expectBroken = (store: ReadonlyStore<EngineStoreState>): void => {
  const { calibrationError, routeStop } = store.get();
  expect(calibrationError).toBeUndefined();
  expect(routeStop).toEqual({ device: 'output', run: 'timing' });
};
