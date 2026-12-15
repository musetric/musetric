import { type AudioDevice } from '@musetric/audio/recording';
import { readTransport } from '@musetric/transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type EnginePlayer } from '../../player/index.js';
import { createEngineCalibration } from '../index.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const settle = async () => vi.advanceTimersByTimeAsync(20);
const settleList = async () => vi.advanceTimersByTimeAsync(300);

const device = (
  kind: AudioDevice['kind'],
  deviceId: string,
  label: string,
  groupId = deviceId,
): AudioDevice => ({ deviceId, groupId, kind, label });

const webKitHidden = [device('audioinput', '', '')];
const webKitRevealed = [
  device('audioinput', '8e9c98', 'Mock audio device 1'),
  device('audioinput', '8e28a8', 'Mock audio device 2'),
];

const chromiumHidden = [
  device('audioinput', '', ''),
  device('audiooutput', '', ''),
];
const chromiumRevealed = [
  device('audioinput', 'default', 'Default - Microphone', 'microphone'),
  device('audioinput', 'microphone', 'Microphone'),
  device('audiooutput', 'default', 'Default - Speakers', 'speakers'),
  device('audiooutput', 'speakers', 'Speakers'),
  device('audiooutput', 'headphones', 'Headphones'),
];

const withDefaultOutput = (deviceId: string): AudioDevice[] => [
  device('audioinput', 'microphone', 'Microphone'),
  device('audiooutput', 'default', 'Default', deviceId),
  ...['speakers', 'headphones']
    .filter((id) => id === deviceId || id === 'speakers')
    .map((id) => device('audiooutput', id, id)),
];

const withMicrophones = (
  microphones: string[],
  outputs: string[],
): AudioDevice[] => [
  ...microphones.map((id) => device('audioinput', id, id)),
  device('audiooutput', 'default', 'Default', 'speakers'),
  ...outputs.map((id) => device('audiooutput', id, id)),
];

const createStage = async (before: AudioDevice[]) => {
  let devices = before;
  const listeners = new Set<() => void>();
  const orders: string[] = [];
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  const store = createStore(initialEngineState);
  const calibration = createEngineCalibration({
    engine: 'browser',
    sampleRate: 48_000,
    audioOutput: fake<EngineAudioOutput>({
      supportsDeviceSelection: false,
      decidesOutputChanges: false,
      setDeviceId: async () => Promise.resolve(),
    }),
    outputClock: fake<EngineOutputClock>({}),
    audioSession: fake<EngineAudioSession>({
      enumerateDevices: async () => Promise.resolve(devices),
      subscribeDevices: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    store,
    getPlayer: () =>
      fake<EnginePlayer>({
        sendLatency: () => undefined,
        stop: async () => {
          orders.push('stop');
          return Promise.resolve();
        },
        unmute: () => {
          orders.push('unmute');
        },
      }),
  });
  await settle();
  return {
    store,
    orders,
    stops: () => orders.filter((order) => order === 'stop').length,
    breakOutput: calibration.followOutputBreak,
    chooseInput: calibration.selectInputDevice,
    play: (take: 'none' | 'arming') => {
      store.update((draft) => {
        draft.session = take === 'none' ? 'playing' : 'taking';
        draft.take = take;
        draft.motion = 'rolling';
        draft.transport = readTransport(draft);
      });
    },
    replace: (next: AudioDevice[]) => {
      devices = next;
    },
    list: async (next: AudioDevice[]) => {
      devices = next;
      for (const listener of listeners) {
        listener();
      }
      await settle();
    },
  };
};

describe('the devices of a browser', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('go on with the first take when WebKit reveals the microphone it hid', async () => {
    const stage = await createStage(webKitHidden);
    stage.play('arming');
    await stage.list(webKitRevealed);
    expect(stage.stops()).toBe(0);
    const state = stage.store.get();
    expect(state.takeRefusal).toBeUndefined();
    expect(state.latencyDevicePairKey).toBe(
      'audioinput:Mock audio device 1|audiooutput:unknown',
    );
  });

  it('go on with the first take when Chromium reveals the output it hid', async () => {
    const stage = await createStage(chromiumHidden);
    stage.play('arming');
    await stage.list(chromiumRevealed);
    expect(stage.stops()).toBe(0);
    const state = stage.store.get();
    expect(state.takeRefusal).toBeUndefined();
    expect(state.latencyDevicePairKey).toBe(
      'audioinput:Microphone|audiooutput:Speakers',
    );
  });

  it('go on with the first take when the list was empty before the grant', async () => {
    const stage = await createStage([]);
    stage.play('arming');
    await stage.list(chromiumRevealed);
    expect(stage.stops()).toBe(0);
    expect(stage.store.get().takeRefusal).toBeUndefined();
  });

  it('stop a take with the output named when the output it had is gone', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play('arming');
    await stage.list(withDefaultOutput('speakers'));
    expect(stage.stops()).toBe(1);
    expect(stage.store.get().takeRefusal).toBe('output');
  });

  it('let the song follow an output that took over without a take', async () => {
    const stage = await createStage([
      ...withDefaultOutput('speakers'),
      device('audiooutput', 'headphones', 'headphones'),
    ]);
    stage.play('none');
    await stage.list(withDefaultOutput('headphones'));
    expect(stage.stops()).toBe(0);
    expect(stage.store.get().takeRefusal).toBeUndefined();
  });

  it('go on with the song when an output appears after a microphone was chosen', async () => {
    const stage = await createStage(
      withMicrophones(['microphone', 'headset'], ['speakers']),
    );
    await stage.chooseInput('headset');
    stage.play('none');
    await stage.list(
      withMicrophones(['microphone', 'headset'], ['speakers', 'headphones']),
    );
    expect(stage.stops()).toBe(0);
    expect(stage.store.get().microphoneDeviceId).toBe('headset');
  });

  it('stop the song when the chosen microphone is gone', async () => {
    const stage = await createStage(
      withMicrophones(['microphone', 'headset'], ['speakers']),
    );
    await stage.chooseInput('headset');
    stage.play('none');
    await stage.list(withMicrophones(['microphone'], ['speakers']));
    expect(stage.stops()).toBe(1);
    expect(stage.store.get().microphoneDeviceId).toBeUndefined();
  });

  it.each([
    ['Chromium', chromiumHidden],
    ['WebKit', webKitHidden],
  ])(
    'stop the song at a break of the output when %s hides them',
    async (_browser, hidden) => {
      const stage = await createStage(hidden);
      stage.play('none');
      await stage.breakOutput();
      expect(stage.orders).toEqual(['stop']);
      expect(stage.store.get().takeRefusal).toBeUndefined();
    },
  );

  it('go on with a take after a break when its browser hides the outputs', async () => {
    const stage = await createStage(webKitRevealed);
    stage.play('arming');
    await stage.breakOutput();
    expect(stage.orders).toEqual(['unmute']);
    expect(stage.store.get().takeRefusal).toBeUndefined();
  });

  it('let the song sound again after a break when its output is still there', async () => {
    const stage = await createStage([
      ...withDefaultOutput('speakers'),
      device('audiooutput', 'headphones', 'headphones'),
    ]);
    stage.play('none');
    const followed = stage.breakOutput();
    stage.replace(withDefaultOutput('headphones'));
    await settleList();
    await followed;
    expect(stage.orders).toEqual(['unmute']);
  });

  it('leave the song silent after a break when its output is gone', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play('none');
    const followed = stage.breakOutput();
    stage.replace(withDefaultOutput('speakers'));
    await settleList();
    await followed;
    expect(stage.stops()).toBeGreaterThan(0);
    expect(stage.orders).not.toContain('unmute');
  });

  it('stop the song when another output takes over first and its own goes next', async () => {
    const both = [
      device('audiooutput', 'headphones', 'headphones'),
      device('audiooutput', 'speakers', 'speakers'),
    ];
    const stage = await createStage([
      device('audiooutput', 'default', 'Default', 'headphones'),
      ...both,
    ]);
    stage.play('none');
    const followed = stage.breakOutput();
    await stage.list([
      device('audiooutput', 'default', 'Default', 'speakers'),
      ...both,
    ]);
    expect(stage.stops()).toBe(0);
    stage.replace(withDefaultOutput('speakers'));
    await settleList();
    await followed;
    expect(stage.orders).toEqual(['stop']);
  });
});
