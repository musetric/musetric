import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type OutputClockReading } from '../../audioOutput/outputClock.js';
import { type EngineAudioSession } from '../../audioSession/engineAudioSession.js';
import { createStore } from '../../common/store.js';
import { createNativeAudioThread } from '../../native/audioThread.js';
import {
  type NativeBridge,
  type NativeEvent,
  type NativeMount,
} from '../../native/bridge.js';
import { type NativeOutputClock } from '../../native/outputClock.js';
import { initialEngineState } from '../../ownState.js';
import { type EngineProject } from '../../project/index.js';
import { isPlaying } from '../../state.js';
import { type PlayerAudioThread } from '../audioThread.js';
import { createGuardedPlayer } from '../guardedPlayer.worklet.js';
import { createEnginePlayer, type EnginePlayer } from '../index.js';
import { createPlayerCore } from '../playerCore.worklet.js';
import { commandWords } from '../playerWords.cross.js';
import { createPlayhead } from '../playhead.cross.js';
import { createEnginePosition } from '../position.js';
import {
  playerDataChannel,
  type PlayerPort,
  type PlayerPortChannel,
  stemTracks,
} from '../protocol.cross.js';
import { createEngineSeeks } from '../seeks.js';
import { blockSize, rate } from './player.fixtures.js';
import { loadStretch } from './stretchModule.js';

const songSeconds = 8;
const framesPerMs = rate / 1000;
const pageFrameMs = 16;
const messageMs = 1;
const microtaskTurns = 30;
const answerLimitMs = 2000;

const noop = (): void => undefined;
const silent = async (): Promise<void> => Promise.resolve();

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const flushMicrotasks = async () => {
  for (let turn = 0; turn < microtaskTurns; turn += 1) {
    await Promise.resolve();
  }
};

type Thread = 'page' | 'audio' | 'worker';

type Task = { atMs: number; run: () => void };

type StageEngine = {
  thread: PlayerAudioThread;
  render: (output: Float32Array[]) => void;
};

export type CursorEngine = 'browser' | 'native';

export type CreateCursorStageOptions = {
  engine: CursorEngine;
  latencyFrames: number;
  burstFrames: number;
  tempo: number;
};

export type DrawnCursor = { atMs: number; frameIndex: number };

export type CursorStage = {
  player: EnginePlayer;
  now: () => number;
  cursor: DrawnCursor[];
  spectrogram: DrawnCursor[];
  soundFrames: () => number;
  delayAnswers: (ms: number) => void;
  blockPage: (ms: number) => void;
  run: (ms: number) => Promise<void>;
  settle: (command: Promise<void>) => Promise<void>;
  close: () => void;
};

export const createCursorStage = async (
  options: CreateCursorStageOptions,
): Promise<CursorStage> => {
  const { latencyFrames, burstFrames } = options;
  const frameCount = songSeconds * rate;
  const burstMs = burstFrames / framesPerMs;
  const renderAheadFrames =
    options.engine === 'native'
      ? latencyFrames
      : latencyFrames - burstFrames / 2;
  const tasks: Record<Thread, Task[]> = { page: [], audio: [], worker: [] };
  const cursor: DrawnCursor[] = [];
  const spectrogram: DrawnCursor[] = [];
  let animationCallbacks: FrameRequestCallback[] = [];
  let nowMs = 0;
  let nextBurstMs = 0;
  let nextFrameMs = 0;
  let contextFrame = 0;
  let soundFrames = 0;
  let answerMs = messageMs;
  let blockedUntilMs = 0;

  vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    animationCallbacks.push(callback);
    return animationCallbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', noop);

  const post = (from: Thread, to: Thread, run: () => void) => {
    const delayMs = from === 'audio' ? answerMs : messageMs;
    tasks[to].push({ atMs: nowMs + delayMs, run });
  };

  const createLink = (first: Thread, second: Thread): PlayerPortChannel => {
    const createEnd = (
      from: Thread,
      to: Thread,
      readOther: () => PlayerPort | undefined,
    ): PlayerPort => ({
      // eslint-disable-next-line musetric/no-null-literal -- a port starts with no handler, as the DOM's MessagePort does
      onmessage: null,
      postMessage: (data) => {
        post(from, to, () => {
          readOther()?.onmessage?.(new MessageEvent('message', { data }));
        });
      },
      close: noop,
    });
    let port2: PlayerPort | undefined = undefined;
    const port1 = createEnd(first, second, () => port2);
    port2 = createEnd(second, first, () => port1);
    return { port1, port2 };
  };

  const layout = { frameCount, pageStarts: [0] };
  const layouts = { lead: layout, backing: layout, instrumental: layout };
  const pages = Object.values(stemTracks).map((track) => ({
    track,
    index: 0,
    frameCount,
    channelCount: 1,
    samples: new Float32Array(frameCount).fill(0.1),
  }));
  const takes = { takes: [], residentPageLimit: pages.length };

  const reading: OutputClockReading = {
    renderAhead: renderAheadFrames / rate,
    clockOffset:
      (burstFrames - latencyFrames) / rate - performance.timeOrigin / 1000,
  };
  const outputClock: NativeOutputClock = {
    read: () => reading,
    subscribe: () => noop,
    whenSettled: silent,
    wake: silent,
    setActive: noop,
    keepRunning: () => noop,
    rests: () => false,
    changeOutput: noop,
    attach: noop,
    open: noop,
    update: noop,
    reopen: noop,
  };

  const openBrowserEngine = (): StageEngine => {
    const control = createLink('page', 'audio');
    const worklet = createGuardedPlayer({
      port: fake<MessagePort>(control.port2),
      sampleRate: rate,
      getCurrentFrame: () => contextFrame,
      measure: false,
    });
    const stretchPath = createRequire(import.meta.url).resolve(
      '@musetric/dsp/stretch.wasm',
    );
    return {
      thread: {
        sampleRate: rate,
        port: control.port1,
        createChannel: () => createLink('audio', 'page'),
        stretchModule: new WebAssembly.Module(readFileSync(stretchPath)),
        running: () => true,
        watchRunning: () => noop,
        onError: noop,
        close: noop,
      },
      render: (output) => {
        worklet.process([[]], output);
      },
    };
  };

  const openNativeEngine = async (): Promise<StageEngine> => {
    const core = createPlayerCore(loadStretch(), rate);
    const listeners = new Set<(event: NativeEvent) => void>();
    const tell = () => {
      const { words, start, end } = core.events();
      const told = Array.from(words.slice(start, end));
      if (told.length === 0) {
        return;
      }
      post('audio', 'page', () => {
        for (const listener of listeners) {
          listener({ type: 'events', words: told });
        }
      });
    };
    const order = (words: number[]) => {
      core.apply(contextFrame, words);
      tell();
    };
    const bridge = fake<NativeBridge>({
      open: async () => Promise.resolve({ output: 'a test', clockOffsetMs: 0 }),
      close: silent,
      listen: (listener: (event: NativeEvent) => void) => {
        listeners.add(listener);
        return noop;
      },
      command: async (words: number[]) => {
        post('page', 'audio', () => {
          order(words);
        });
        return Promise.resolve();
      },
      metronome: silent,
      mount: async (mount: NativeMount) => {
        core.mount(layouts, takes);
        for (const page of pages) {
          core.put(page);
        }
        order(commandWords.mount(mount.frameCount));
        return Promise.resolve();
      },
    });
    const openThread = createNativeAudioThread({
      bridge,
      outputClock,
      sampleRate: rate,
    });
    return {
      thread: await openThread(),
      render: (output) => {
        if (core.begin(contextFrame, blockSize, 0)) {
          core.end();
          core.play(output, blockSize);
        }
        tell();
      },
    };
  };

  const engine =
    options.engine === 'native'
      ? await openNativeEngine()
      : openBrowserEngine();

  const store = createStore(initialEngineState);
  store.update((state) => {
    state.frameCount = frameCount;
    state.outputLatencyFrameCount = renderAheadFrames;
    state.tempoRatio = options.tempo;
  });
  const position = createEnginePosition();
  const seeks = createEngineSeeks();
  const spectrogramPlayhead = createPlayhead(rate);
  const player = createEnginePlayer({
    openAudioThread: async () => Promise.resolve(engine.thread),
    audioOutput: fake<EngineAudioOutput>({ play: silent }),
    outputClock,
    audioSession: fake<EngineAudioSession>({}),
    store,
    getProject: () => fake<EngineProject>({ requestTarget: noop }),
    position,
    seeks,
    connect: async () => {
      const data = createLink('page', 'audio');
      const project = playerDataChannel.outbound(data.port1);
      project.bindHandlers({ requestWindow: noop, ownPages: noop });
      project.methods.mount({ projectId: 1, frameCount, layouts, ...takes });
      if (options.engine === 'browser') {
        for (const page of pages) {
          project.methods.putPage(page);
        }
      }
      const playhead = createLink(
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
      post('page', 'worker', () => {
        spectrogramPlayhead.awaitStop(stop);
      });
    },
    rebuildOutput: silent,
  });

  const sendPosition = () => {
    const frameIndex = position.read();
    const { revision } = seeks.read();
    post('page', 'worker', () => {
      spectrogramPlayhead.writeFrameIndex(frameIndex, revision);
    });
  };
  position.subscribe(() => {
    if (!isPlaying(store.get())) {
      sendPosition();
    }
  });
  seeks.subscribe(sendPosition);

  const render = () => {
    for (let frames = 0; frames < burstFrames; frames += blockSize) {
      const output = [new Float32Array(blockSize), new Float32Array(blockSize)];
      engine.render(output);
      if (output[0].some((sample) => sample !== 0)) {
        soundFrames += blockSize;
      }
      contextFrame += blockSize;
    }
  };

  const deliver = async (thread: Thread) => {
    const due = tasks[thread].filter((task) => task.atMs <= nowMs);
    tasks[thread] = tasks[thread].filter((task) => task.atMs > nowMs);
    for (const task of due) {
      task.run();
      await flushMicrotasks();
    }
  };

  const drawPage = async () => {
    const callbacks = animationCallbacks;
    animationCallbacks = [];
    for (const callback of callbacks) {
      callback(nowMs);
    }
    await flushMicrotasks();
    cursor.push({ atMs: nowMs, frameIndex: position.read() });
  };

  const step = async () => {
    await deliver('audio');
    if (nowMs >= nextBurstMs) {
      nextBurstMs += burstMs;
      render();
    }
    await deliver('worker');
    const pageRuns = nowMs >= blockedUntilMs;
    if (nowMs >= nextFrameMs) {
      nextFrameMs += pageFrameMs;
      spectrogram.push({
        atMs: nowMs,
        frameIndex: spectrogramPlayhead.readFrameIndex(),
      });
      if (pageRuns) {
        await drawPage();
      }
    }
    if (pageRuns) {
      await deliver('page');
    }
    nowMs += 1;
  };

  const run = async (ms: number) => {
    const untilMs = nowMs + ms;
    while (nowMs < untilMs) {
      await step();
    }
  };

  const settle = async (command: Promise<void>) => {
    const state = { settled: false };
    const tracked = command.finally(() => {
      state.settled = true;
    });
    await flushMicrotasks();
    const limitMs = nowMs + answerLimitMs;
    while (!state.settled) {
      if (nowMs >= limitMs) {
        throw new Error('The engine did not answer the command');
      }
      await step();
    }
    return tracked;
  };

  await settle(player.boot());

  return {
    player,
    now: () => nowMs,
    cursor,
    spectrogram,
    soundFrames: () => soundFrames,
    delayAnswers: (ms) => {
      answerMs = ms;
    },
    blockPage: (ms) => {
      blockedUntilMs = nowMs + ms;
    },
    run,
    settle,
    close: () => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    },
  };
};
