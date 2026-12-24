import { type EngineState, heardBlockSeconds } from '@musetric/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeWithSelector } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import { createVoiceCalibration } from '../voiceCalibration.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

const sampleRate = 1000;
const lineSeconds = 5;
const sungSeconds = 4;
const lineCount = 8;

const subtitle = Array.from({ length: lineCount }, (_, line) => {
  const start = line * lineSeconds;
  const words = Array.from({ length: sungSeconds }, (__, word) => ({
    text: 'la',
    start: start + word,
    end: start + word + 0.9,
  }));
  return { start, end: start + sungSeconds, text: 'la la la la', words };
});

const lufsOf = (level: number, seconds: number) =>
  Array.from({ length: Math.round(seconds / heardBlockSeconds) }, (_, block) =>
    (block * heardBlockSeconds) % lineSeconds < sungSeconds ? level : -90,
  );

const lead = { blockSeconds: 0.1, lufs: lufsOf(-20, lineCount * lineSeconds) };

const settle = async () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

const open = async () => {
  const store = createStore<EngineState>()(
    subscribeWithSelector(() =>
      fake<EngineState>({
        loopTries: [],
        metronomeBeats: [],
        tempoRatio: 1,
        voiceLevel: { gainDb: 10 },
      }),
    ),
  );
  const putBack = vi.fn(async () => Promise.resolve());
  const player = {
    setAside: vi.fn(async () => Promise.resolve(putBack)),
    setRange: vi.fn((range: EngineState['range']) => {
      if (store.getState().loopTries.length === 0) {
        store.setState({ range });
      }
    }),
    seek: vi.fn(),
    stop: vi.fn(async () => {
      store.setState({ loopTryPhase: undefined });
      return Promise.resolve();
    }),
    deleteTry: vi.fn(() => {
      store.setState({ loopTries: [] });
    }),
    recordTry: vi.fn(async () => {
      store.setState({ loopTryPhase: 'armed' });
      return Promise.resolve();
    }),
    setTrackVolume: vi.fn(),
    playRange: vi.fn(),
  };
  holder.engine = {
    store: { get: store.getState, subscribe: store.subscribe },
    position: { read: () => 11 * sampleRate },
    opened: { sampleRate },
    microphoneAccess: { use: async () => Promise.resolve(true) },
    view: { setViewWindow: vi.fn() },
    voiceLevel: {
      bringToSinger: vi.fn((offsetDb: number) => {
        store.setState({
          voiceLevel: fake({
            gainDb: store.getState().voiceLevel.gainDb - offsetDb,
          }),
        });
      }),
    },
    player,
  };
  const calibration = createVoiceCalibration({
    projectId: 1,
    subtitle,
    lead,
    songGainDb: 0,
  });
  if (!calibration) {
    throw new Error('The song has no piece');
  }
  const close = calibration.open();
  await settle();
  const endTry = (level: number) => {
    store.setState({
      loopTryPhase: undefined,
      loopTries: [
        { id: 'try', number: 1, startFrame: 0, frameCount: 0, tempoRatio: 1 },
      ],
    });
    const { piece } = calibration.store.getState();
    const songSeconds = piece?.fromSeconds ?? 0;
    const seconds = (piece?.toSeconds ?? 0) - songSeconds;
    const from = Math.round(songSeconds / heardBlockSeconds);
    store.setState({
      heardTake: {
        takeId: 'try',
        runs: [
          {
            songSeconds,
            tempo: 1,
            lufs: lufsOf(level, songSeconds + seconds).slice(from),
          },
        ],
      },
    });
  };
  return { calibration, store, player, putBack, close, endTry };
};

describe('the calibration by a sung piece', () => {
  vi.stubGlobal('requestAnimationFrame', () => 0);
  vi.stubGlobal('cancelAnimationFrame', () => undefined);

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('begins with the line where the song stood', async () => {
    const { calibration, store } = await open();
    expect(calibration.store.getState().piece).toMatchObject({ first: 8 });
    expect(store.getState().range?.fromFrame).toBeCloseTo(9.7 * sampleRate);
  });

  it('brings the microphone to the singer and lets the piece be heard so', async () => {
    const { calibration, store, player, endTry } = await open();
    await calibration.sing();
    expect(calibration.store.getState().step).toBe('singing');
    endTry(-32);
    const { step, heard } = calibration.store.getState();
    expect(step).toBe('done');
    expect(heard?.offsetDb).toBeCloseTo(-12, 1);
    expect(store.getState().voiceLevel.gainDb).toBeCloseTo(22, 1);
    const last = player.setTrackVolume.mock.calls.at(-1);
    expect(last?.at(0)).toBe('recording');
    expect(last?.at(1)).toBeCloseTo(10 ** (12 / 20), 1);
  });

  it('says so when no voice came and keeps the microphone', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    endTry(-90);
    expect(calibration.store.getState().step).toBe('silent');
    expect(store.getState().voiceLevel.gainDb).toBe(10);
    expect(store.getState().loopTries).toEqual([]);
  });

  it('asks again when the singing is stopped', async () => {
    const { calibration, store } = await open();
    await calibration.sing();
    calibration.stop();
    await settle();
    expect(calibration.store.getState().step).toBe('ask');
    expect(store.getState().voiceLevel.gainDb).toBe(10);
  });

  it('drops what was sung when another piece is chosen', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    endTry(-32);
    calibration.goBeside('before');
    expect(calibration.store.getState()).toMatchObject({
      step: 'ask',
      heard: undefined,
      piece: { first: 4 },
    });
    expect(store.getState().loopTries).toEqual([]);
    expect(store.getState().range?.fromFrame).toBeCloseTo(4.7 * sampleRate);
  });

  it('puts the song back once, however fast it is closed', async () => {
    const { putBack, close } = await open();
    close();
    await settle();
    expect(putBack).toHaveBeenCalledTimes(1);
  });
});
