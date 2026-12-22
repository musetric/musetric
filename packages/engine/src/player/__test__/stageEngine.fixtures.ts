import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createNativeAudioThread } from '../../native/audioThread.js';
import {
  type NativeBridge,
  type NativeEvent,
  type NativeMount,
} from '../../native/bridge.js';
import { type NativeOutputClock } from '../../native/outputClock.js';
import { type PlayerAudioThread } from '../audioThread.js';
import { createGuardedPlayer } from '../guardedPlayer.worklet.js';
import { createPlayerCore } from '../playerCore.worklet.js';
import { commandWords } from '../playerWords.cross.js';
import {
  playerDataChannel,
  type PlayerPort,
  stemTracks,
} from '../protocol.cross.js';
import { blockSize, rate } from './player.fixtures.js';
import { loadStretch } from './stretchModule.js';
import { type Threads } from './threads.fixtures.js';

const noop = (): void => undefined;
const silent = async (): Promise<void> => Promise.resolve();

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const createSong = (frameCount: number) => {
  const layout = { frameCount, pageStarts: [0] };
  const tracks = Object.values(stemTracks);
  return {
    layouts: { lead: layout, backing: layout, instrumental: layout },
    takes: { takes: [], residentPageLimit: tracks.length },
    createPages: () =>
      tracks.map((track) => ({
        track,
        index: 0,
        frameCount,
        channelCount: 1,
        samples: new Float32Array(frameCount).fill(0.1),
      })),
  };
};

const createSongMount = (frameCount: number, ownPages: boolean) => {
  const { layouts, takes, createPages } = createSong(frameCount);
  return (dataPort: PlayerPort) => {
    const project = playerDataChannel.outbound(dataPort);
    project.bindHandlers({ requestWindow: noop, ownPages: noop });
    project.methods.mount({ projectId: 1, frameCount, layouts, ...takes });
    if (ownPages) {
      return;
    }
    for (const page of createPages()) {
      project.methods.putPage(page);
    }
  };
};

export type StageEngine = {
  thread: PlayerAudioThread;
  mountSong: (dataPort: PlayerPort) => void;
  render: (output: Float32Array[]) => void;
};

export type CreateStageEngineOptions = {
  threads: Threads;
  outputClock: NativeOutputClock;
  frameCount: number;
  getCurrentFrame: () => number;
  outputBreakMs?: number;
};

const createBrowserEngine = async (
  options: CreateStageEngineOptions,
): Promise<StageEngine> => {
  const { threads } = options;
  const control = threads.link('page', 'audio');
  const worklet = createGuardedPlayer({
    port: fake<MessagePort>(control.port2),
    sampleRate: rate,
    getCurrentFrame: options.getCurrentFrame,
    measure: false,
  });
  const stretchPath = createRequire(import.meta.url).resolve(
    '@musetric/dsp/stretch.wasm',
  );
  return Promise.resolve({
    thread: {
      sampleRate: rate,
      outputBreakMs: options.outputBreakMs,
      port: control.port1,
      createChannel: () => threads.link('audio', 'page'),
      stretchModule: new WebAssembly.Module(readFileSync(stretchPath)),
      running: () => true,
      watchRunning: () => noop,
      onError: noop,
      close: noop,
    },
    mountSong: createSongMount(options.frameCount, false),
    render: (output) => {
      worklet.process([[]], output);
    },
  });
};

const createNativeEngine = async (
  options: CreateStageEngineOptions,
): Promise<StageEngine> => {
  const { threads, getCurrentFrame } = options;
  const song = createSong(options.frameCount);
  const core = createPlayerCore(loadStretch(), rate);
  const listeners = new Set<(event: NativeEvent) => void>();
  const tell = () => {
    const { words, start, end } = core.events();
    const told = Array.from(words.slice(start, end));
    if (told.length === 0) {
      return;
    }
    threads.post('audio', 'page', () => {
      for (const listener of listeners) {
        listener({ type: 'events', words: told });
      }
    });
  };
  const order = (words: number[]) => {
    core.apply(getCurrentFrame(), words);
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
      threads.post('page', 'audio', () => {
        order(words);
      });
      return Promise.resolve();
    },
    metronome: silent,
    keepLoopTries: silent,
    mount: async (mount: NativeMount) => {
      core.mount(song.layouts, song.takes);
      for (const page of song.createPages()) {
        core.put(page);
      }
      order(commandWords.mount(mount.frameCount));
      return Promise.resolve();
    },
  });
  const openThread = createNativeAudioThread({
    bridge,
    outputClock: options.outputClock,
    sampleRate: rate,
  });
  return {
    thread: await openThread(),
    mountSong: createSongMount(options.frameCount, true),
    render: (output) => {
      if (core.begin(getCurrentFrame(), blockSize, 0)) {
        core.end();
        core.play(output, blockSize);
      }
      tell();
    },
  };
};

export type StageEngineKind = 'browser' | 'native';

export const createStageEngine: Record<
  StageEngineKind,
  (options: CreateStageEngineOptions) => Promise<StageEngine>
> = {
  browser: createBrowserEngine,
  native: createNativeEngine,
};
