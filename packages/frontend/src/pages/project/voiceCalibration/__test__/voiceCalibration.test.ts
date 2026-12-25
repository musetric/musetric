import { type EngineState, heardBlockSeconds } from '@musetric/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeWithSelector } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import { useProjectStore } from '../../store.js';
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

const ownTry = {
  id: 'own',
  number: 1,
  startFrame: 0,
  frameCount: 0,
  tempoRatio: 1,
};

const createStage = (state: object = {}) => {
  const store = createStore<EngineState>()(
    subscribeWithSelector(() =>
      fake<EngineState>({
        loopTries: [],
        metronomeBeats: [],
        tempoRatio: 1,
        voiceLevel: { gainDb: 10 },
        microphoneAccess: { status: 'allowed' },
        transport: { playing: false },
        ...state,
      }),
    ),
  );
  const putBack = vi.fn(async () => Promise.resolve());
  let moved: (frameIndex: number) => void = vi.fn();
  const player = {
    setAside: vi.fn(async () => {
      await settle();
      store.setState({ loopTries: [], range: undefined });
      return putBack;
    }),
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
    play: vi.fn(),
  };
  const use = vi.fn(async () => Promise.resolve(true));
  holder.engine = {
    store: { get: store.getState, subscribe: store.subscribe },
    position: {
      read: () => 11 * sampleRate,
      subscribe: (listener: (frameIndex: number) => void) => {
        moved = listener;
        return vi.fn();
      },
    },
    opened: { sampleRate },
    microphoneAccess: { use },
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
  const finishTry = () => {
    store.setState({
      loopTryPhase: undefined,
      loopTries: [
        { id: 'try', number: 1, startFrame: 0, frameCount: 0, tempoRatio: 1 },
      ],
    });
  };
  const endTry = (level: number, sungFor = Infinity) => {
    finishTry();
    const { piece } = calibration.store.getState();
    const songSeconds = piece?.fromSeconds ?? 0;
    const seconds = (piece?.toSeconds ?? 0) - songSeconds;
    const from = Math.round(songSeconds / heardBlockSeconds);
    store.setState({
      heardTake: {
        takeId: 'try',
        gainDb: 12,
        runs: [
          {
            songSeconds,
            tempo: 1,
            lufs: lufsOf(level, songSeconds + seconds)
              .slice(from)
              .map((lufs, block) =>
                block * heardBlockSeconds < sungFor ? lufs : -90,
              ),
          },
        ],
      },
    });
  };
  const moveTo = (seconds: number) => {
    moved(seconds * sampleRate);
  };
  return {
    calibration,
    store,
    player,
    use,
    putBack,
    moveTo,
    finishTry,
    endTry,
  };
};

const open = async (state?: object) => {
  const stage = createStage(state);
  const close = stage.calibration.open();
  await settle();
  await settle();
  return { ...stage, close };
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

  it('changes who is heard where the piece plays', async () => {
    const { calibration, player, endTry } = await open();
    await calibration.sing();
    player.seek.mockClear();
    endTry(-32);
    const from = calibration.store.getState().piece?.fromSeconds ?? 0;
    expect(player.seek.mock.calls).toEqual([[from * sampleRate, 'player']]);
    vi.clearAllMocks();
    for (const listening of ['singer', 'singer', 'you'] as const) {
      calibration.listen(listening);
    }
    expect(player.setTrackVolume).toHaveBeenCalledTimes(12);
    expect(player.play).toHaveBeenCalledTimes(3);
    expect(player.seek).not.toHaveBeenCalled();
    expect(player.stop).not.toHaveBeenCalled();
  });

  it('measures from the end of the piece until its answer', async () => {
    const { calibration, store, player, moveTo, finishTry, endTry } =
      await open();
    await calibration.sing();
    moveTo(12);
    moveTo(7);
    expect(calibration.store.getState().step).toBe('singing');
    store.setState({ loopTryPhase: 'writing' });
    moveTo(20);
    expect(calibration.store.getState().step).toBe('singing');
    moveTo(9.7);
    expect(calibration.store.getState().step).toBe('measuring');
    player.stop.mockClear();
    finishTry();
    expect(player.stop).toHaveBeenCalled();
    expect(calibration.store.getState().step).toBe('measuring');
    vi.clearAllMocks();
    calibration.goTo(0);
    await calibration.sing();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
    endTry(-32);
    expect(calibration.store.getState().step).toBe('done');
  });

  it('says that too little was heard when only a part was sung', async () => {
    const { calibration, store, endTry } = await open();
    await calibration.sing();
    endTry(-32, 3);
    expect(calibration.store.getState().step).toBe('short');
    expect(store.getState().voiceLevel.gainDb).toBe(10);
    expect(store.getState().loopTries).toEqual([]);
  });

  it('leaves the song alone until it is aside', async () => {
    const { calibration, store, player } = createStage({ loopTries: [ownTry] });
    const close = calibration.open();
    calibration.goTo(0);
    calibration.dragOver(0, 9);
    await calibration.sing();
    close();
    expect(store.getState().loopTries).toEqual([ownTry]);
    expect(player.deleteTry).not.toHaveBeenCalled();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
    await settle();
    await settle();
    expect(player.deleteTry).not.toHaveBeenCalled();
    expect(player.setRange).not.toHaveBeenCalled();
  });

  it('leaves the song alone once it is closed', async () => {
    const { calibration, player, endTry, close } = await open();
    await calibration.sing();
    endTry(-32);
    close();
    vi.clearAllMocks();
    calibration.listen('you');
    calibration.again();
    await calibration.sing();
    expect(player.setTrackVolume).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
    expect(player.setRange).not.toHaveBeenCalled();
    expect(player.recordTry).not.toHaveBeenCalled();
  });

  it.each([
    ['closed', false],
    ['closed and opened again', true],
  ])(
    'drops a press when it is %s while the browser asks',
    async (_, reopened) => {
      const { calibration, player, use, close } = await open({
        microphoneAccess: { status: 'unasked' },
      });
      const answer = Promise.withResolvers<boolean>();
      use.mockReturnValueOnce(answer.promise);
      const sung = calibration.sing();
      expect(useProjectStore.getState().takeWaiting).toBe(true);
      close();
      if (reopened) {
        calibration.open();
        await settle();
        await settle();
      }
      answer.resolve(true);
      await sung;
      expect(player.recordTry).not.toHaveBeenCalled();
      expect(calibration.store.getState().step).toBe('ask');
      expect(useProjectStore.getState().takeWaiting).toBe(false);
    },
  );

  it('sings once the browser allows the microphone', async () => {
    const { calibration, player, use } = await open({
      microphoneAccess: { status: 'unasked' },
    });
    const answer = Promise.withResolvers<boolean>();
    use.mockReturnValueOnce(answer.promise);
    const sung = calibration.sing();
    answer.resolve(true);
    await sung;
    expect(player.recordTry).toHaveBeenCalledTimes(1);
  });

  it('ends the wait of a Record pressed before', async () => {
    useProjectStore.getState().setTakeWaiting(true);
    await open();
    expect(useProjectStore.getState().takeWaiting).toBe(false);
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
