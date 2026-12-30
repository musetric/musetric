import {
  clampGainDb,
  type Engine,
  type EngineState,
  heardBlockSeconds,
  type HeardRun,
  type HearingRun,
  mostUnlimitedGainDb,
  type RunOnRoute,
  type RunWays,
  type VoiceLevelState,
} from '@musetric/engine';
import { vi } from 'vitest';
import { subscribeWithSelector } from 'zustand/middleware';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createVoiceCalibration } from '../voiceCalibration.js';
import { getVoiceHandle } from '../voiceHandle.js';

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
export const fake = <Type>(value: object): Type => value as Type;

export const sampleRate = 1000;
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

const lufsOf = (level: number, seconds: number, roomDb = -90) =>
  Array.from({ length: Math.round(seconds / heardBlockSeconds) }, (_, block) =>
    (block * heardBlockSeconds) % lineSeconds < sungSeconds ? level : roomDb,
  );

const lead = { blockSeconds: 0.1, lufs: lufsOf(-20, lineCount * lineSeconds) };

export const settle = async () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

type HeardVoice = Parameters<Engine['voiceLevel']['keepHeard']>[0];

type PluggedInput = Pick<VoiceLevelState, 'inputKey'>;

const createVoiceLevel = (store: StoreApi<EngineState>) => {
  const { gainDb: unsetGainDb } = store.getState().voiceLevel;
  let sungGainDb: number | undefined = undefined;
  let asideDb = 0;
  let unlimited = false;
  const refresh = (input?: PluggedInput) => {
    const gainDb = clampGainDb((sungGainDb ?? unsetGainDb) + asideDb);
    store.setState((now) => ({
      voiceLevel: {
        ...now.voiceLevel,
        ...input,
        gainDb: unlimited ? Math.min(gainDb, mostUnlimitedGainDb) : gainDb,
        singerGainDb: sungGainDb,
      },
    }));
  };
  return {
    plug: (inputKey: string, setGainDb: number) => {
      sungGainDb = setGainDb;
      asideDb = 0;
      refresh({ inputKey });
    },
    setGain: vi.fn((gainDb: number) => {
      asideDb = clampGainDb(gainDb) - (sungGainDb ?? unsetGainDb);
      refresh();
    }),
    keepHeard: vi.fn((heard: HeardVoice) => {
      sungGainDb = store.getState().voiceLevel.gainDb - heard.heardDb;
      ({ asideDb } = heard);
      refresh();
    }),
    holdUnlimited: vi.fn(() => {
      unlimited = true;
      refresh();
      return () => {
        unlimited = false;
        refresh();
      };
    }),
  };
};

const createRoute = (store: StoreApi<EngineState>) => {
  let leave: (() => void) | undefined = undefined;
  const begin = (run: HearingRun, ways?: RunWays): RunOnRoute => {
    const stopped = Promise.withResolvers<void>();
    let isStopped = false;
    leave = () => {
      isStopped = true;
      store.setState({ routeStop: { device: 'microphone', run, kept: false } });
      stopped.resolve();
      ways?.stop?.();
    };
    store.setState({ routeStop: undefined });
    return {
      whenStopped: stopped.promise,
      isStopped: () => isStopped,
      askStopped: async () => Promise.resolve(isStopped),
      tellKept: vi.fn(),
      end: () => {
        leave = undefined;
      },
    };
  };
  return {
    route: { refresh: vi.fn(async () => Promise.resolve()), begin },
    leaveRoute: () => {
      leave?.();
    },
  };
};

export const ownTry = {
  id: 'own',
  number: 1,
  startFrame: 0,
  frameCount: 0,
  tempoRatio: 1,
};

export type SungVoice = {
  level: number;
  seconds?: number;
  silentAfter?: number;
  roomDb?: number;
  topDb?: number;
};

export type EngineHolder = { engine: object };

export const createStage = (holder: EngineHolder, state: object = {}) => {
  const store = createStore<EngineState>()(
    subscribeWithSelector(() =>
      fake<EngineState>({
        loopTries: [],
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
      if (store.getState().loopTryPhase === undefined) {
        store.setState({ range });
      }
    }),
    seek: vi.fn<Engine['player']['seek']>(),
    stop: vi.fn(async () => {
      store.setState({ loopTryPhase: undefined });
      return Promise.resolve();
    }),
    selectTry: vi.fn<Engine['player']['selectTry']>(),
    deleteTry: vi.fn((id: string) => {
      store.setState((now) => ({
        loopTries: now.loopTries.filter((sung) => sung.id !== id),
      }));
    }),
    recordTry: vi.fn(async () => {
      store.setState({ loopTryPhase: 'armed' });
      return Promise.resolve();
    }),
    setTrackVolume: vi.fn<Engine['player']['setTrackVolume']>(),
    play: vi.fn<Engine['player']['play']>(),
  };
  const use = vi.fn(async () => Promise.resolve(true));
  const voiceLevel = createVoiceLevel(store);
  const { route, leaveRoute } = createRoute(store);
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
    route,
    view: { setViewWindow: vi.fn() },
    voiceLevel,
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
  const readPiece = () => {
    const { fromSeconds = 0, toSeconds = 0 } =
      calibration.store.getState().piece ?? {};
    return { fromSeconds, toSeconds };
  };
  const createRun = (sung: SungVoice): HeardRun => {
    const { level, seconds = Infinity, topDb = -20 } = sung;
    const { silentAfter = Infinity, roomDb } = sung;
    const { fromSeconds, toSeconds } = readPiece();
    const from = Math.round(fromSeconds / heardBlockSeconds);
    const to = Math.min(toSeconds, fromSeconds + seconds);
    return {
      songSeconds: fromSeconds,
      tempo: 1,
      topDb: lufsOf(topDb, to).slice(from),
      lufs: lufsOf(level, to, roomDb)
        .slice(from)
        .map((lufs, block) =>
          block * heardBlockSeconds < silentAfter ? lufs : -90,
        ),
    };
  };
  const singLive = (sung: SungVoice) => {
    store.setState({
      loopTryPhase: 'writing',
      loopTryLoudness: createRun(sung),
    });
  };
  let number = 0;
  const finishTry = (sung: SungVoice) => {
    number += 1;
    const id = `try ${number}`;
    const { fromSeconds, toSeconds } = readPiece();
    const { seconds = toSeconds - fromSeconds } = sung;
    store.setState((now) => ({
      loopTryPhase: undefined,
      loopTries: [
        ...now.loopTries,
        {
          id,
          number,
          startFrame: fromSeconds * sampleRate,
          frameCount: seconds * sampleRate,
          tempoRatio: 1,
        },
      ],
    }));
    return id;
  };
  const endTry = async (sung: SungVoice) => {
    const takeId = finishTry(sung);
    store.setState({
      heardTake: {
        takeId,
        gainDb: 12,
        songReached: false,
        runs: [createRun(sung)],
      },
    });
    await settle();
  };
  const moveTo = (seconds: number) => {
    moved(seconds * sampleRate);
  };
  return {
    calibration,
    store,
    player,
    voiceLevel,
    use,
    putBack,
    moveTo,
    singLive,
    finishTry,
    endTry,
    leaveRoute,
  };
};

export const asLoud = { level: -20 };
export const quiet = { level: -32 };
export const silent = { level: -90 };
export const underNoise = { level: -38, roomDb: -45 };

export const openStage = async (holder: EngineHolder, state?: object) => {
  const stage = createStage(holder, state);
  const close = stage.calibration.open();
  await settle();
  await settle();
  const { calibration, store, player } = stage;
  return {
    ...stage,
    close,
    read: calibration.store.getState,
    readGain: () => store.getState().voiceLevel.gainDb,
    readHandle: () =>
      getVoiceHandle(calibration.store.getState(), store.getState().voiceLevel),
    readVolume: () =>
      player.setTrackVolume.mock.calls.findLast(
        (call) => call[0] === 'recording',
      )?.[1],
  };
};
