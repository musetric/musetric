import { type AudioDevice } from '@musetric/audio/recording';
import { vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { createEngineCalibration } from '../../calibration/index.js';
import { createStore } from '../../common/store.js';
import { initialEngineState } from '../../ownState.js';
import { type EngineProject } from '../../project/index.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { isPlaying } from '../../state.js';
import { createEnginePlayer, type EnginePlayer } from '../index.js';
import { createPlayhead } from '../playhead.cross.js';
import { createEnginePosition } from '../position.js';
import { createEngineSeeks } from '../seeks.js';
import {
  createStageOutputClock,
  type StageOutput,
} from './outputClock.fixtures.js';
import { blockSize, rate } from './player.fixtures.js';
import { createStageEngine } from './stageEngine.fixtures.js';
import { createThreads, flushMicrotasks } from './threads.fixtures.js';

export const songSeconds = 8;
const framesPerMs = rate / 1000;
const pageFrameMs = 16;
const answerLimitMs = 2000;

const noop = (): void => undefined;
const silent = async (): Promise<void> => Promise.resolve();

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

export type CreateCursorStageOptions = StageOutput & {
  tempo: number;
  outputBreakMs?: number;
  readDevices?: () => Promise<AudioDevice[]>;
};

export type DrawnCursor = { atMs: number; frameIndex: number };
type ToldCard = { atMs: number; moves: boolean };

export type CursorStage = {
  player: EnginePlayer;
  playing: () => boolean;
  now: () => number;
  cursor: DrawnCursor[];
  spectrogram: DrawnCursor[];
  card: ToldCard[];
  sound: Float32Array[];
  soundFrames: () => number;
  heardStartsMs: number[];
  delayAnswers: (ms: number) => void;
  blockPage: (ms: number) => void;
  standOutput: (ms: number) => number;
  changeDevices: () => void;
  shiftClock: (seconds: number) => void;
  run: (ms: number) => Promise<void>;
  settle: (command: Promise<void>) => Promise<void>;
  close: () => void;
};

export const createCursorStage = async (
  options: CreateCursorStageOptions,
): Promise<CursorStage> => {
  const { burstFrames, latencyFrames } = options;
  const frameCount = songSeconds * rate;
  const threads = createThreads();
  const cursor: DrawnCursor[] = [];
  const spectrogram: DrawnCursor[] = [];
  const card: ToldCard[] = [];
  const heardStartsMs: number[] = [];
  const sound: Float32Array[] = [];
  let animationCallbacks: FrameRequestCallback[] = [];
  let nextBurstMs = 0;
  let nextFrameMs = 0;
  let contextFrame = 0;
  let soundFrames = 0;
  let sounded = false;
  let blockedUntilMs = 0;

  vi.spyOn(performance, 'now').mockImplementation(threads.now);
  vi.spyOn(Date, 'now').mockImplementation(threads.now);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    animationCallbacks.push(callback);
    return animationCallbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', noop);
  vi.stubGlobal('localStorage', { getItem: noop, setItem: noop });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

  const stageOutput = createStageOutputClock(
    options,
    () => contextFrame / rate,
  );
  const outputClock = stageOutput.clock;
  const engine = await createStageEngine[options.engine]({
    threads,
    outputClock,
    frameCount,
    getCurrentFrame: () => contextFrame,
    outputBreakMs: options.outputBreakMs,
  });

  const store = createStore(initialEngineState);
  store.update((state) => {
    state.frameCount = frameCount;
    state.outputLatencyFrameCount =
      (outputClock.read()?.renderAhead ?? 0) * rate;
    state.tempoRatio = options.tempo;
  });
  store.subscribe(
    (state) => isPlaying(state) && !state.outputStanding,
    (moves) => {
      card.push({ atMs: threads.now(), moves });
    },
  );
  const position = createEnginePosition();
  const seeks = createEngineSeeks();
  const spectrogramPlayhead = createPlayhead(rate);
  const audioOutput = fake<EngineAudioOutput>({ play: silent });
  let tellDevicesChanged = noop;
  const audioSession = fake<EngineAudioSession>({
    enumerateDevices: options.readDevices,
    subscribeDevices: (listener: () => void) => {
      tellDevicesChanged = listener;
      return noop;
    },
  });
  const route = createStageRoute({ store, audioOutput, audioSession });
  const player = createEnginePlayer({
    openAudioThread: async () => Promise.resolve(engine.thread),
    audioOutput,
    outputClock,
    audioSession,
    route,
    store,
    getProject: () => fake<EngineProject>({ requestTarget: noop }),
    position,
    seeks,
    connect: async () => {
      const data = threads.link('page', 'audio');
      engine.mountSong(data.port1);
      const playhead = threads.link(
        options.engine === 'native' ? 'page' : 'audio',
        'worker',
      );
      spectrogramPlayhead.connect(playhead.port2);
      return Promise.resolve({
        dataPort: fake<MessagePort>(data.port2),
        playheadPorts: [fake<MessagePort>(playhead.port1)],
        mounted: true,
      });
    },
    onStopSent: (stop) => {
      threads.post('page', 'worker', () => {
        spectrogramPlayhead.awaitStop(stop);
      });
    },
    onSoundGap: (gap) => {
      store.update((state) => {
        state.outputStanding = gap.offsetAfter === undefined;
      });
      threads.post('page', 'worker', () => {
        spectrogramPlayhead.followGap(gap);
      });
    },
    onOutputBroke: (sinceMs) => {
      if (options.readDevices) {
        void player.holdForAnswer(async () => route.answerBreak(sinceMs));
      }
    },
    rebuildOutput: silent,
  });
  if (options.readDevices) {
    createEngineCalibration({
      engine: options.engine,
      sampleRate: rate,
      route,
      outputClock,
      audioSession,
      store,
      getPlayer: () => player,
    });
    route.start(player.leaveRoute);
  }

  const sendPosition = () => {
    const frameIndex = position.read();
    const { revision } = seeks.read();
    threads.post('page', 'worker', () => {
      spectrogramPlayhead.writeFrameIndex(frameIndex, revision);
    });
  };
  position.subscribe(() => {
    if (!isPlaying(store.get())) {
      sendPosition();
    }
  });
  seeks.subscribe(sendPosition);

  const renderBurst = () => {
    for (let frames = 0; frames < burstFrames; frames += blockSize) {
      const output = [new Float32Array(blockSize), new Float32Array(blockSize)];
      engine.render(output);
      sound.push(output[0]);
      const sounds = output[0].some((sample) => sample !== 0);
      if (sounds) {
        soundFrames += blockSize;
      }
      if (sounds && !sounded) {
        heardStartsMs.push(
          threads.now() + (frames + latencyFrames - burstFrames) / framesPerMs,
        );
      }
      sounded = sounds;
      contextFrame += blockSize;
    }
  };

  const drawPage = async () => {
    const callbacks = animationCallbacks;
    animationCallbacks = [];
    for (const callback of callbacks) {
      callback(threads.now());
    }
    await flushMicrotasks();
    cursor.push({ atMs: threads.now(), frameIndex: position.read() });
  };

  const step = async () => {
    const nowMs = threads.now();
    const pageRuns = nowMs >= blockedUntilMs;
    const frameDue = nowMs >= nextFrameMs;
    await threads.deliver('audio');
    if (nowMs >= nextBurstMs) {
      nextBurstMs += burstFrames / framesPerMs;
      if (stageOutput.renders()) {
        renderBurst();
      }
    }
    await threads.deliver('worker');
    if (frameDue) {
      nextFrameMs += pageFrameMs;
      spectrogram.push({
        atMs: nowMs,
        frameIndex: spectrogramPlayhead.readFrameIndex(),
      });
    }
    if (pageRuns && (frameDue || blockedUntilMs === nowMs)) {
      await drawPage();
    }
    if (pageRuns) {
      await threads.deliver('page');
    }
    threads.pass(1);
    vi.advanceTimersByTime(1);
  };

  const run = async (ms: number) => {
    const untilMs = threads.now() + ms;
    while (threads.now() < untilMs) {
      await step();
    }
  };

  const settle = async (command: Promise<void>) => {
    const state = { settled: false };
    const tracked = command.finally(() => {
      state.settled = true;
    });
    await flushMicrotasks();
    const limitMs = threads.now() + answerLimitMs;
    while (!state.settled) {
      if (threads.now() >= limitMs) {
        throw new Error('The engine did not answer the command');
      }
      await step();
    }
    return tracked;
  };

  await settle(player.boot());

  return {
    player,
    playing: () => isPlaying(store.get()),
    now: threads.now,
    cursor,
    spectrogram,
    card,
    sound,
    soundFrames: () => soundFrames,
    heardStartsMs,
    delayAnswers: threads.delayAnswers,
    blockPage: (ms) => {
      blockedUntilMs = threads.now() + ms;
    },
    standOutput: stageOutput.stand,
    changeDevices: () => {
      tellDevicesChanged();
    },
    shiftClock: stageOutput.shift,
    run,
    settle,
    close: () => {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    },
  };
};
