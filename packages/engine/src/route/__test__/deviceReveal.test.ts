import { type AudioDevice } from '@musetric/audio/recording';
import { readTransport } from '@musetric/transport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { createStageRoute } from './route.fixtures.js';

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

const bothWith = (deviceId: string): AudioDevice[] => [
  device('audioinput', 'microphone', 'Microphone'),
  device('audiooutput', 'default', 'Default', deviceId),
  device('audiooutput', 'headphones', 'headphones'),
  device('audiooutput', 'speakers', 'speakers'),
];

const createStage = async (before: AudioDevice[]) => {
  let read = async () => Promise.resolve(before);
  const listeners = new Set<() => void>();
  let stops = 0;
  let pair: string | undefined = undefined;
  const store = createStore(initialEngineState);
  const route = createStageRoute({
    store,
    audioSession: {
      enumerateDevices: async () => read(),
      subscribeDevices: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  route.onPairShown((shown) => {
    pair = shown;
  });
  route.start(async () => {
    stops += 1;
    store.update((draft) => {
      draft.session = 'idle';
      draft.transport = readTransport(draft);
    });
    return Promise.resolve();
  });
  await settle();
  return {
    store,
    stops: () => stops,
    pair: () => pair,
    answerBreak: route.answerBreak,
    chooseInput: route.chooseInput,
    chooseOutput: route.chooseOutput,
    begin: route.begin,
    play: () => {
      store.update((draft) => {
        draft.session = 'playing';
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
    vi.restoreAllMocks();
  });

  it('go on with the first take when WebKit reveals the microphone it hid', async () => {
    const stage = await createStage(webKitHidden);
    const take = stage.begin('take');
    await stage.list(webKitRevealed);
    expect(take.isStopped()).toBe(false);
    expect(stage.stops()).toBe(0);
    expect(stage.store.get().routeStop).toBeUndefined();
    expect(stage.pair()).toBe(
      'audioinput:Mock audio device 1|audiooutput:unknown',
    );
  });

  it('go on with the first take when Chromium reveals the output it hid', async () => {
    const stage = await createStage(chromiumHidden);
    const take = stage.begin('take');
    await stage.list(chromiumRevealed);
    expect(take.isStopped()).toBe(false);
    expect(stage.stops()).toBe(0);
    expect(stage.pair()).toBe('audioinput:Microphone|audiooutput:Speakers');
  });

  it('go on with the first take when the list was empty before the grant', async () => {
    const stage = await createStage([]);
    const take = stage.begin('take');
    await stage.list(chromiumRevealed);
    expect(take.isStopped()).toBe(false);
    expect(stage.store.get().routeStop).toBeUndefined();
  });

  it.each([
    [
      'output',
      'gone',
      withDefaultOutput('headphones'),
      withDefaultOutput('speakers'),
    ],
    ['output', 'takenOver', bothWith('speakers'), bothWith('headphones')],
    [
      'microphone',
      'gone',
      withMicrophones(['right', 'left'], ['speakers']),
      withMicrophones(['left'], ['speakers']),
    ],
    [
      'microphone',
      'takenOver',
      withMicrophones(['left', 'right'], ['speakers']),
      withMicrophones(['right', 'left'], ['speakers']),
    ],
  ] as const)(
    'stop a take whose %s is %s, and a song only without its output',
    async (changed, became, before, after) => {
      const stage = await createStage([...before]);
      const take = stage.begin('take');
      await stage.list([...after]);
      expect(take.isStopped()).toBe(true);
      expect(stage.store.get().routeStop?.device).toBe(changed);

      const played = await createStage([...before]);
      played.play();
      await played.list([...after]);
      const stops = changed === 'output' && became === 'gone';
      expect(played.stops()).toBe(stops ? 1 : 0);
    },
  );

  it('stop a take but not a song when another device is chosen', async () => {
    const stage = await createStage(
      withMicrophones(['microphone', 'headset'], ['speakers', 'headphones']),
    );
    stage.play();
    await stage.chooseOutput('headphones');
    await stage.chooseInput('headset');
    expect(stage.stops()).toBe(0);
    const take = stage.begin('take');
    await stage.chooseOutput('speakers');
    expect(take.isStopped()).toBe(true);
    const next = stage.begin('take');
    await stage.chooseInput('microphone');
    expect(next.isStopped()).toBe(true);
    expect(stage.store.get().routeStop?.device).toBe('microphone');
  });

  it('stop a take whose chosen microphone is gone, and give the choice up', async () => {
    const stage = await createStage(
      withMicrophones(['microphone', 'headset'], ['speakers']),
    );
    await stage.chooseInput('headset');
    const take = stage.begin('take');
    await stage.list(withMicrophones(['microphone'], ['speakers']));
    expect(take.isStopped()).toBe(true);
    expect(stage.store.get().microphoneDeviceId).toBeUndefined();
  });

  it('go on with the song when an output appears after a microphone was chosen', async () => {
    const stage = await createStage(
      withMicrophones(['microphone', 'headset'], ['speakers']),
    );
    await stage.chooseInput('headset');
    stage.play();
    await stage.list(
      withMicrophones(['microphone', 'headset'], ['speakers', 'headphones']),
    );
    expect(stage.stops()).toBe(0);
    expect(stage.store.get().microphoneDeviceId).toBe('headset');
  });

  it.each([
    ['Chromium', chromiumHidden],
    ['WebKit', webKitHidden],
  ])(
    'stop the song at a break of the output when %s hides them',
    async (_browser, hidden) => {
      const stage = await createStage(hidden);
      stage.play();
      await stage.answerBreak(Date.now());
      expect(stage.stops()).toBe(1);
      expect(stage.store.get().routeStop).toEqual({
        device: 'output',
        run: 'song',
        kept: false,
      });
    },
  );

  it('go on with a take after a break when its browser hides the outputs', async () => {
    const stage = await createStage(webKitRevealed);
    const take = stage.begin('take');
    stage.play();
    await stage.answerBreak(Date.now());
    expect(take.isStopped()).toBe(false);
    expect(stage.stops()).toBe(0);
  });

  it('stop a take when they cannot be read after a break', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    const take = stage.begin('take');
    stage.hang();
    const answered = stage.answerBreak(Date.now());
    await vi.advanceTimersByTimeAsync(2000);
    await answered;
    expect(take.isStopped()).toBe(true);
    expect(stage.store.get().routeStop?.run).toBe('take');
  });

  it('let the song sound again after a break when its output is still there', async () => {
    const stage = await createStage(bothWith('speakers'));
    stage.play();
    const answered = stage.answerBreak(Date.now());
    stage.replace(withDefaultOutput('headphones'));
    await settleList();
    await answered;
    expect(stage.stops()).toBe(0);
  });

  it('let the song sound again after a break when the clock was set back', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play();
    vi.setSystemTime(Date.now() - 3_600_000);
    const answered = stage.answerBreak(Date.now());
    await settleList();
    await answered;
    expect(stage.stops()).toBe(0);
  });

  it('stay shown when no list can be read after a break, and stop only one more song', async () => {
    const shown = withDefaultOutput('headphones');
    const stage = await createStage(shown);
    stage.play();
    stage.fail();
    const failed = stage.answerBreak(Date.now());
    await settleList();
    await failed;
    expect(stage.stops()).toBe(1);
    await settle();
    expect(stage.store.get().audioDevices).toEqual(shown);
    stage.play();
    stage.replace(withDefaultOutput('speakers'));
    await stage.answerBreak(Date.now());
    expect(stage.stops()).toBe(2);
    await settle();
    expect(stage.store.get().audioDevices).toEqual(
      withDefaultOutput('speakers'),
    );
    stage.play();
    const answered = stage.answerBreak(Date.now());
    await settleList();
    await answered;
    expect(stage.stops()).toBe(2);
  });

  it('stop the song after a break when its output is gone, and tell it once', async () => {
    const stage = await createStage(withDefaultOutput('headphones'));
    stage.play();
    const answered = stage.answerBreak(Date.now());
    stage.replace(withDefaultOutput('speakers'));
    await settleList();
    await answered;
    expect(stage.store.get().session).toBe('idle');
    expect(stage.store.get().routeStop?.run).toBe('song');
  });

  it('stop the song when another output takes over first and its own goes next', async () => {
    const stage = await createStage(bothWith('headphones'));
    stage.play();
    const answered = stage.answerBreak(Date.now());
    await stage.list(bothWith('speakers'));
    expect(stage.stops()).toBe(0);
    stage.replace(withDefaultOutput('speakers'));
    await settleList();
    await answered;
    expect(stage.store.get().session).toBe('idle');
  });
});
