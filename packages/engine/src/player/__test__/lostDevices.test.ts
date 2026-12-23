import { type AudioDevice } from '@musetric/audio/recording';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { createEngineCalibration } from '../../calibration/index.js';
import { type EnginePlayer } from '../index.js';
import { rate } from './player.fixtures.js';
import { createSeam, flush } from './seam.fixtures.js';

const quantaOfSeconds = (seconds: number) => Math.round((seconds * rate) / 128);
const listSettleMs = 300;
const readLimitMs = 1000;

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
const speakersFirst = [
  output('default', 'speakers'),
  output('headphones'),
  output('speakers'),
];
const headphonesGone = [output('default', 'speakers'), output('speakers')];
const outputs = [output('headphones'), output('speakers'), output('usb')];
const without = (...lost: string[]): AudioDevice[] => [
  microphone,
  output('default', lost.includes('headphones') ? 'speakers' : 'headphones'),
  ...outputs.filter((device) => !lost.includes(device.deviceId)),
];

type Reset = () => Promise<void>;

const open = async (decidesOutputChanges = false) => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  let read = async () => Promise.resolve(headphones);
  let reset: Reset = async () => Promise.resolve();
  const listeners = new Set<() => void>();
  const calibration = createEngineCalibration({
    engine: decidesOutputChanges ? 'native' : 'browser',
    sampleRate: rate,
    audioOutput: fake<EngineAudioOutput>({
      supportsDeviceSelection: true,
      decidesOutputChanges,
      setDeviceId: async () => reset(),
    }),
    outputClock: seam.outputClock,
    audioSession: fake<EngineAudioSession>({
      enumerateDevices: async () => read(),
      subscribeDevices: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    }),
    store: seam.store,
    getPlayer: () => seam.player,
  });
  await flush();
  return {
    ...seam,
    chooseInput: calibration.selectInputDevice,
    chooseOutput: calibration.selectOutputDevice,
    lose: async () =>
      seam.player.answerBreak(Date.now(), calibration.stopsAtBreak),
    readDevices: (next: () => Promise<AudioDevice[]>) => {
      read = next;
    },
    resetOutput: (next: Reset) => {
      reset = next;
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

type Stage = Awaited<ReturnType<typeof open>>;

describe('a command around the loss of an output that the browser names', () => {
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

  it('begins the take of a Record held for the answer when the list comes while it arms', async () => {
    const stage = await open();
    await stage.player.play();
    const late = Promise.withResolvers<AudioDevice[]>();
    stage.readDevices(async () => late.promise);
    const answered = stage.lose();
    const recording = stage.player.record(1);
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().take).toBe('arming');
    late.resolve(headphonesGone);
    await flush();
    stage.microphone.open();
    await stage.pass(0);
    await recording;
    expect(stage.store.get().audioDevices).toEqual(headphonesGone);
    expect(stage.store.get().take).toBe('recording');
  });

  it('begins the take of a Record held for the answer when the reset of a chosen output is slow', async () => {
    const stage = await open();
    await stage.chooseOutput('headphones');
    await stage.player.play();
    const slow = Promise.withResolvers<void>();
    stage.resetOutput(async () => slow.promise);
    const answered = stage.lose();
    const recording = stage.player.record(1);
    stage.list(headphonesGone);
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().take).toBe('arming');
    slow.resolve();
    await flush();
    stage.microphone.open();
    await stage.pass(0);
    await recording;
    expect(stage.store.get().take).toBe('recording');
  });

  it('tells that the take is not recorded when the list that came late has not its microphone', async () => {
    const stage = await open();
    await stage.chooseInput('microphone');
    await stage.player.play();
    const late = Promise.withResolvers<AudioDevice[]>();
    stage.readDevices(async () => late.promise);
    const answered = stage.lose();
    const recording = stage.player.record(1);
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().take).toBe('arming');
    late.resolve(headphonesGone);
    await flush();
    stage.microphone.open();
    await recording;
    expect(stage.store.get().take).toBe('none');
    expect(stage.store.get().takeRefusal).toBe('unstarted');
  });

  it.each([
    ['Play', 'browser', 'playing'],
    ['Play', 'native', 'playing'],
    ['Record', 'browser', 'taking'],
    ['Record', 'native', 'taking'],
  ])(
    'keeps a %s that waits for a take to finish when another output is chosen, the engine %s',
    async (command, engine, session) => {
      const stage = await open(engine === 'native');
      await stage.record();
      const stopping = stage.player.stop();
      stage.microphone.open();
      const pressed =
        command === 'Play' ? stage.player.play() : stage.player.record(1);
      const chosen = stage.chooseOutput('speakers');
      expect(stage.store.get().session).toBe('stopping');
      await stopping;
      await chosen;
      await stage.pass(0);
      await pressed;
      expect(stage.store.get().session).toBe(session);
    },
  );

  it('keeps a Play that waits for a take to finish when another output takes over', async () => {
    const stage = await open();
    await stage.record();
    const stopping = stage.player.stop();
    const playing = stage.player.play();
    stage.list(speakersFirst);
    await stopping;
    await playing;
    expect(stage.store.get().audioDevices).toEqual(speakersFirst);
    expect(stage.store.get().session).toBe('playing');
  });

  it.each([
    ['nothing', async () => Promise.resolve(), undefined],
    ['a Play', async (player: EnginePlayer) => player.play(), undefined],
    ['a Record', async (player: EnginePlayer) => player.record(1), 'stopped'],
  ])(
    'keeps a stopped take whole at a loss with its outputs hidden and drops %s that waited for it',
    async (_waited, press, takeRefusal) => {
      const finishTake = async (lost: boolean) => {
        const stage = await open();
        stage.list([]);
        await flush();
        await stage.record();
        const stopping = stage.player.stop();
        stage.microphone.open();
        const pressed = press(stage.player);
        const answered = lost ? stage.lose() : undefined;
        await stopping;
        const saved = stage.host.slice(0, 2);
        const take = [stage.hostFrames(), stage.position.read(), saved];
        await answered;
        return { ...stage, pressed, take };
      };
      const whole = await finishTake(false);
      const stage = await finishTake(true);
      await stage.pressed;
      expect(stage.take).toEqual(whole.take);
      expect(stage.store.get().session).toBe('idle');
      expect(stage.store.get().takeRefusal).toBe(takeRefusal);
    },
  );

  it('tells that a Record pressed before the loss was told is not recorded', async () => {
    const stage = await open();
    await stage.player.play();
    const stopping = stage.player.stop();
    const recording = stage.player.record(1);
    const answered = stage.lose();
    stage.list(headphonesGone);
    await stopping;
    await stage.pass(listSettleMs);
    await answered;
    await recording;
    expect(stage.store.get().take).toBe('none');
    expect(stage.store.get().takeRefusal).toBe('stopped');
  });

  it('keeps a Play pressed after the list told of the loss while the reset is slow', async () => {
    const stage = await open();
    await stage.chooseOutput('headphones');
    await stage.player.play();
    const slow = Promise.withResolvers<void>();
    stage.resetOutput(async () => slow.promise);
    stage.list(headphonesGone);
    await flush();
    await stage.pass(0);
    expect(stage.store.get().session).toBe('idle');
    await stage.player.play();
    const answered = stage.lose();
    await stage.pass(listSettleMs + readLimitMs);
    await answered;
    expect(stage.store.get().session).toBe('playing');
    slow.resolve();
  });

  it.each([0, 100, 400])(
    'stops the song when the output chosen in it goes %d ms after the choice',
    async (afterMs) => {
      const stage = await open();
      stage.list(without());
      await flush();
      await stage.player.play();
      await stage.chooseOutput('usb');
      await stage.pass(afterMs);
      expect(stage.toWorklet).not.toContain('stop');
      const answered = stage.lose();
      stage.list(without('usb'));
      await stage.pass(listSettleMs);
      await answered;
      expect(stage.store.get().audioOutputDeviceId).toBeUndefined();
      expect(stage.store.get().session).toBe('idle');
    },
  );

  it('stops the song when the output chosen in it goes while the browser switches to it', async () => {
    const stage = await open();
    stage.list(without());
    await flush();
    await stage.player.play();
    const slow = Promise.withResolvers<void>();
    stage.resetOutput(async () => slow.promise);
    const chosen = stage.chooseOutput('usb');
    stage.list(without('usb'));
    slow.resolve();
    await chosen;
    const answered = stage.lose();
    await stage.pass(listSettleMs);
    await answered;
    expect(stage.store.get().session).toBe('idle');
  });

  it.each([
    [
      'another output is chosen',
      async (stage: Stage) => stage.chooseOutput('usb'),
      'headphones',
      'usb',
    ],
    [
      'two are chosen in a row',
      async (stage: Stage) => {
        const first = stage.chooseOutput('usb');
        await stage.chooseOutput('speakers');
        await first;
      },
      'usb',
      'speakers',
    ],
    [
      'the default is chosen again',
      async (stage: Stage) => {
        await stage.chooseOutput('usb');
        await stage.chooseOutput(undefined);
      },
      'usb',
      'headphones',
    ],
    [
      'a choice fails',
      async (stage: Stage) => {
        stage.resetOutput(async () => Promise.reject(new Error('No output')));
        await stage.chooseOutput('usb');
      },
      'usb',
      'headphones',
    ],
  ])(
    'follows only the output in use after %s',
    async (_after, choose, spare, used) => {
      const stage = await open();
      stage.list(without());
      await flush();
      await stage.player.play();
      await choose(stage);
      stage.list(without(spare));
      await stage.pass(listSettleMs);
      expect(stage.store.get().session).toBe('playing');
      const answered = stage.lose();
      stage.list(without(spare, used));
      await stage.pass(listSettleMs);
      await answered;
      expect(stage.store.get().session).toBe('idle');
    },
  );

  it('begins a take after a choice with no wait for a list, and the next list leaves it', async () => {
    const stage = await open();
    stage.readDevices(async () => new Promise(() => undefined));
    await stage.chooseOutput('speakers');
    await stage.record();
    stage.list(without());
    await stage.pass(0);
    expect(stage.store.get().take).toBe('recording');
    expect(stage.store.get().takeRefusal).toBeUndefined();
  });
});
