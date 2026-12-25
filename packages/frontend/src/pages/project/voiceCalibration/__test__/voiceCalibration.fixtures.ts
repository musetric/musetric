import {
  type Engine,
  type EngineState,
  heardBlockSeconds,
} from '@musetric/engine';
import { vi } from 'vitest';
import { subscribeWithSelector } from 'zustand/middleware';
import { createStore } from 'zustand/vanilla';
import { createVoiceCalibration } from '../voiceCalibration.js';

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

const lufsOf = (level: number, seconds: number) =>
  Array.from({ length: Math.round(seconds / heardBlockSeconds) }, (_, block) =>
    (block * heardBlockSeconds) % lineSeconds < sungSeconds ? level : -90,
  );

const lead = { blockSeconds: 0.1, lufs: lufsOf(-20, lineCount * lineSeconds) };

export const settle = async () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

export const ownTry = {
  id: 'own',
  number: 1,
  startFrame: 0,
  frameCount: 0,
  tempoRatio: 1,
};

export type EngineHolder = { engine: object };

export const createStage = (holder: EngineHolder, state: object = {}) => {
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
    seek: vi.fn<Engine['player']['seek']>(),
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
    setTrackVolume: vi.fn<Engine['player']['setTrackVolume']>(),
    play: vi.fn<Engine['player']['play']>(),
  };
  const use = vi.fn(async () => Promise.resolve(true));
  const trial = { keep: vi.fn<() => void>(), end: vi.fn<() => void>() };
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
    calibration: { refreshDevices: vi.fn(async () => Promise.resolve()) },
    view: { setViewWindow: vi.fn() },
    voiceLevel: {
      tryHeard: vi.fn((heardDb: number) => {
        store.setState((now) => ({
          voiceLevel: { ...now.voiceLevel, asideDb: heardDb },
        }));
        return trial;
      }),
      setAside: vi.fn((asideDb: number) => {
        const { voiceLevel } = store.getState();
        const gainDb = voiceLevel.gainDb - voiceLevel.asideDb + asideDb;
        store.setState({ voiceLevel: { ...voiceLevel, gainDb, asideDb } });
      }),
      keepHeard: vi.fn<Engine['voiceLevel']['keepHeard']>((voice) => {
        const { gainDb } = store.getState().voiceLevel;
        store.setState({
          voiceLevel: fake({ gainDb: gainDb - voice.heardDb + voice.asideDb }),
        });
        return vi.fn();
      }),
      holdUnlimited: vi.fn(() => {
        const { voiceLevel } = store.getState();
        const setGain = (gainDb: number) => {
          store.setState((now) => ({
            voiceLevel: { ...now.voiceLevel, gainDb },
          }));
        };
        setGain(Math.min(10, voiceLevel.gainDb));
        return () => {
          if (store.getState().voiceLevel.inputKey === voiceLevel.inputKey) {
            setGain(voiceLevel.gainDb);
          }
        };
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
  const endTry = (level: number, sungFor = Infinity, topDb = -20) => {
    finishTry();
    const { piece } = calibration.store.getState();
    const songSeconds = piece?.fromSeconds ?? 0;
    const seconds = (piece?.toSeconds ?? 0) - songSeconds;
    const from = Math.round(songSeconds / heardBlockSeconds);
    store.setState({
      heardTake: {
        takeId: 'try',
        gainDb: 12,
        songReached: false,
        runs: [
          {
            songSeconds,
            tempo: 1,
            topDb: lufsOf(topDb, songSeconds + seconds).slice(from),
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
    trial,
    putBack,
    moveTo,
    finishTry,
    endTry,
  };
};
