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
  let read = async () => Promise.resolve(before);
  const listeners = new Set<() => void>();
  let stops = 0;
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
      enumerateDevices: async () => read(),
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
          stops += 1;
          return Promise.resolve();
        },
        leaveOutput: async () => {
          stops += 1;
          return Promise.resolve();
        },
      }),
  });
  await settle();
  return {
    store,
    stops: () => stops,
    stopsAtBreak: calibration.stopsAtBreak,
    chooseInput: calibration.selectInputDevice,
    chooseOutput: calibration.selectOutputDevice,
    play: (take: 'none' | 'arming') => {
      store.update((draft) => {
        draft.session = take === 'none' ? 'playing' : 'taking';
        draft.take = take;
        draft.motion = 'rolling';
        draft.transport = readTransport(draft);
      });
    },
    replace: (next: AudioDevice[]) => {
      read = async () => Promise.resolve(next);
    },
    hang: () => {
      read = async () => new Promise(() => undefined);
    },
    fail: () => {
      read = async () => Promise.reject(new Error('The list failed'));
    },
    list: async (next: AudioDevice[]) => {
      read = async () => Promise.resolve(next);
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

  it('stop a take with the output named when another output takes over', async () => {
    const stage = await createStage([
      ...withDefaultOutput('speakers'),
      device('audiooutput', 'headphones', 'headphones'),
    ]);
    stage.play('arming');
    await stage.list(withDefaultOutput('headphones'));
    expect(stage.stops()).toBe(1);
    expect(stage.store.get().takeRefusal).toBe('output');
  });

  it('stop a take but not a song when another output is chosen', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play('none');
    await stage.chooseOutput('speakers');
    expect(stage.stops()).toBe(0);
    stage.play('arming');
    await stage.chooseOutput('headphones');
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
      expect(await stage.stopsAtBreak(Date.now())).toBe(true);
      expect(stage.store.get().takeRefusal).toBeUndefined();
    },
  );

  it('go on with a take after a break when its browser hides the outputs', async () => {
    const stage = await createStage(webKitRevealed);
    stage.play('arming');
    expect(await stage.stopsAtBreak(Date.now())).toBe(false);
    expect(stage.store.get().takeRefusal).toBeUndefined();
  });

  it('stop a take with the output named when they cannot be read after a break', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play('arming');
    const answered = stage.stopsAtBreak(Date.now());
    stage.hang();
    await vi.advanceTimersByTimeAsync(2000);
    expect(await answered).toBe(true);
    expect(stage.store.get().takeRefusal).toBe('output');
  });

  it('let the song sound again after a break when its output is still there', async () => {
    const stage = await createStage([
      ...withDefaultOutput('speakers'),
      device('audiooutput', 'headphones', 'headphones'),
    ]);
    stage.play('none');
    const answered = stage.stopsAtBreak(Date.now());
    stage.replace(withDefaultOutput('headphones'));
    await settleList();
    expect(await answered).toBe(false);
    expect(stage.stops()).toBe(0);
  });

  it('let the song sound again after a break when the clock was set back', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play('none');
    vi.setSystemTime(Date.now() - 3_600_000);
    const answered = stage.stopsAtBreak(Date.now());
    await settleList();
    expect(await answered).toBe(false);
  });

  it('stay shown when no list can be read after a break, and stop only one more song', async () => {
    const shown = withDefaultOutput('headphones');
    const stage = await createStage(shown);
    stage.play('none');
    stage.fail();
    const failed = stage.stopsAtBreak(Date.now());
    await settleList();
    expect(await failed).toBe(true);
    await settle();
    expect(stage.store.get().audioDevices).toEqual(shown);
    stage.replace(withDefaultOutput('speakers'));
    expect(await stage.stopsAtBreak(Date.now())).toBe(true);
    await settle();
    expect(stage.store.get().audioDevices).toEqual(
      withDefaultOutput('speakers'),
    );
    const answered = stage.stopsAtBreak(Date.now());
    await settleList();
    expect(await answered).toBe(false);
  });

  it('stop the song after a break when its output is gone', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play('none');
    const answered = stage.stopsAtBreak(Date.now());
    stage.replace(withDefaultOutput('speakers'));
    await settleList();
    expect(await answered).toBe(true);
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
    const answered = stage.stopsAtBreak(Date.now());
    await stage.list([
      device('audiooutput', 'default', 'Default', 'speakers'),
      ...both,
    ]);
    expect(stage.stops()).toBe(0);
    stage.replace(withDefaultOutput('speakers'));
    await settleList();
    expect(await answered).toBe(true);
  });
});
