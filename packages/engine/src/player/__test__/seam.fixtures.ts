/* eslint-disable musetric/no-classes, musetric/no-this-expression */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { vi } from 'vitest';
import { type EngineAudioOutput } from '../../audioOutput/index.js';
import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import { createStore, type Store } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type EngineProject } from '../../project/index.js';
import { type EngineFault } from '../../protocol.cross.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { createWorkletAudioThread } from '../audioThread.js';
import {
  createGuardedPlayer,
  type GuardedPlayer,
} from '../guardedPlayer.worklet.js';
import { createEnginePlayer, type EnginePlayer } from '../index.js';
import { createEnginePosition, type EnginePosition } from '../position.js';
import { playerDataChannel } from '../protocol.cross.js';
import { recordingStreamChannel } from '../recordingStream.cross.js';
import { createEngineSeeks, type EngineSeeks } from '../seeks.js';
import { createStretchCompiler } from '../stretchModule.js';
import { createMicrophone, type Microphone } from './microphone.fixtures.js';
import { blockSize, mountTracks, rate, sungTry } from './player.fixtures.js';
import { isPortMessage, type PostHook, watchPosts } from './posts.fixtures.js';
import { createSeamContext, type SeamContext } from './seamContext.fixtures.js';

const songSeconds = 8;
const screenFrameQuanta = 6;
const settleQuantumLimit = 2000;

const noop = (): void => undefined;

export const flush = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
};

const replaceBoot = (port: MessagePort, replacement?: object) => {
  const post = port.postMessage.bind(port);
  Object.assign(port, {
    postMessage: (message: unknown, transfer: Transferable[] = []) => {
      if (!isPortMessage(message) || message.type !== 'boot') {
        post(message, transfer);
      } else if (replacement) {
        post(replacement, transfer);
      }
    },
  });
};

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

export type Seam = {
  player: EnginePlayer;
  route: ReturnType<typeof createStageRoute>;
  store: Store<EngineStoreState>;
  position: EnginePosition;
  seeks: EngineSeeks;
  host: string[];
  toWorklet: string[];
  fromWorklet: string[];
  microphone: Microphone;
  failWake: (failure: Error) => void;
  turnOutput: SeamContext['turn'];
  outputClock: EngineOutputClock;
  onPostToWorklet: (type: string, hook: PostHook) => void;
  onPostFromWorklet: (type: string, hook: PostHook) => void;
  injectFault: (fault: EngineFault) => void;
  breakBoots: (count: number) => void;
  holdBoots: (count: number) => void;
  postToWorklet: (message: unknown) => void;
  deliverFromWorklet: (message: unknown) => Promise<void>;
  hostFrames: () => number;
  rebuilds: () => number;
  run: (quanta: number) => Promise<void>;
  frame: () => Promise<void>;
  close: () => void;
};
type FakeWorklet = {
  player: GuardedPlayer;
  processing: boolean;
  post: (message: unknown) => void;
  deliver: (message: unknown) => void;
  reportError: (error: unknown) => void;
};

export type CreateSeamOptions = {
  before?: (store: Store<EngineStoreState>) => void;
  bootFault?: true;
  measure?: true;
  devices?: Omit<Parameters<typeof createStageRoute>[0], 'store'>;
};

export const createSeam = async (
  options: CreateSeamOptions = {},
): Promise<Seam> => {
  const frameCount = songSeconds * rate;
  const store = createStore(initialEngineState);
  options.before?.(store);
  store.update((state) => {
    state.frameCount = frameCount;
  });
  const host: string[] = [];
  const toWorklet: string[] = [];
  const fromWorklet: string[] = [];
  let contextFrame = 0;
  let hostFrames = 0;
  let faulted = options.bootFault === true;
  let brokenBoots = options.bootFault ? Infinity : 0;
  let heldBoots = 0;
  let worklet: FakeWorklet | undefined = undefined;
  let onPostToWorklet: Seam['onPostToWorklet'] = noop;
  let onPostFromWorklet: Seam['onPostFromWorklet'] = noop;
  const animationCallbacks: FrameRequestCallback[] = [];
  let wakeFailure: Error | undefined = undefined;

  class FakeAudioWorkletNode {
    readonly port: MessagePort;
    readonly connect = noop;
    readonly disconnect = noop;
    onprocessorerror: ((event: ErrorEvent) => void) | undefined = undefined;

    constructor() {
      const channel = new MessageChannel();
      this.port = channel.port1;
      if (heldBoots > 0) {
        heldBoots -= 1;
        replaceBoot(channel.port1);
      } else if (brokenBoots > 0) {
        brokenBoots -= 1;
        replaceBoot(channel.port1, { type: 'boot', payload: {} });
      }
      onPostToWorklet = watchPosts(channel.port1, toWorklet);
      onPostFromWorklet = watchPosts(channel.port2, fromWorklet);
      worklet = {
        player: createGuardedPlayer({
          port: channel.port2,
          sampleRate: rate,
          getCurrentFrame: () => contextFrame,
          measure: true,
        }),
        processing: true,
        post: (message) => {
          channel.port1.postMessage(message);
        },
        deliver: (message) => {
          channel.port1.onmessage?.call(
            channel.port1,
            new MessageEvent('message', { data: message }),
          );
        },
        reportError: (error) => {
          setImmediate(() => {
            this.onprocessorerror?.(
              new ErrorEvent('processorerror', { message: String(error) }),
            );
          });
        },
      };
    }
  }

  const stretchBytes = readFileSync(
    createRequire(import.meta.url).resolve('@musetric/dsp/stretch.wasm'),
  );
  vi.stubGlobal('AudioWorkletNode', FakeAudioWorkletNode);
  vi.stubGlobal('fetch', async () =>
    Promise.resolve({ arrayBuffer: async () => Promise.resolve(stretchBytes) }),
  );
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    animationCallbacks.push(callback);
    return animationCallbacks.length;
  });
  vi.stubGlobal('cancelAnimationFrame', noop);

  const { context, turn } = createSeamContext(() => contextFrame / rate);
  const audioOutput = fake<EngineAudioOutput>({
    getOutputNode: () => ({}),
    measureGain: options.measure ? { setDb: noop, readDb: () => 0 } : undefined,
    supportsDeviceSelection: false,
    getDeviceId: () => undefined,
    setDeviceId: async () => Promise.resolve(),
    play: async () => Promise.resolve(),
    attach: async () => Promise.resolve(),
  });
  const outputClock: EngineOutputClock = {
    read: () => undefined,
    subscribe: () => noop,
    whenSettled: async () => Promise.resolve(),
    whenRead: async () => Promise.resolve(),
    wake: async () =>
      wakeFailure ? Promise.reject(wakeFailure) : Promise.resolve(),
    setActive: noop,
    keepRunning: () => noop,
    rests: () => false,
    leave: noop,
    comeBack: noop,
    changeOutput: noop,
    readStand: () => undefined,
    attach: noop,
  };
  const startRecordingStream: EngineProject['startRecordingStream'] = (
    recording,
  ) => {
    host.push('recording.start');
    recordingStreamChannel.outbound(recording.port).bindHandlers({
      chunk: (message) => {
        hostFrames += message.samples.length;
      },
      flush: noop,
    });
  };
  const project = fake<EngineProject>({
    discardLoopTries: noop,
    selectLoopTry: noop,
    deleteLoopTry: (tryId: string) => host.push(`try.delete ${tryId}`),
    requestTarget: noop,
    startRecordingStream,
    finishRecordingStream: async () => {
      host.push('recording.finish');
      return Promise.resolve();
    },
    settleLoopTry: async (keep: boolean) => {
      host.push(keep ? 'try.keep' : 'try.drop');
      return Promise.resolve(keep ? sungTry : undefined);
    },
  });
  const microphone = createMicrophone();
  const projectPorts: MessagePort[] = [];
  const silence = new Float32Array(frameCount);
  let rebuilds = 0;
  const position = createEnginePosition();
  const seeks = createEngineSeeks();
  const route = createStageRoute({ ...options.devices, store });
  const player = createEnginePlayer({
    openAudioThread: createWorkletAudioThread({
      getContext: () => context,
      audioOutput,
      compileStretch: createStretchCompiler(),
      outputBreakMs: 150,
    }),
    audioOutput,
    outputClock,
    audioSession: microphone.session,
    route,
    store,
    getProject: () => project,
    position,
    seeks,
    connect: async () => {
      const data = new MessageChannel();
      const playhead = new MessageChannel();
      projectPorts.push(data.port2, playhead.port2);
      mountTracks(
        playerDataChannel.outbound(data.port2),
        frameCount,
        { lead: [silence], backing: [silence], instrumental: [silence] },
        [],
      );
      return Promise.resolve({
        dataPort: data.port1,
        playheadPorts: [playhead.port1],
        mounted: true,
      });
    },
    onStopSent: noop,
    onSoundGap: noop,
    rebuildOutput: async () => {
      rebuilds += 1;
      return Promise.resolve();
    },
    onOutputBroke: noop,
  });
  await player.boot();
  await flush();

  const readWorklet = () => {
    if (!worklet) {
      throw new Error('The player has no node');
    }
    return worklet;
  };

  const run = async (quanta: number) => {
    for (
      let index = 0;
      index < quanta && context.state === 'running';
      index += 1
    ) {
      const current = readWorklet();
      const outputs = [
        new Float32Array(blockSize),
        new Float32Array(blockSize),
      ];
      if (current.processing) {
        try {
          current.player.process([[new Float32Array(blockSize)]], outputs);
        } catch (error) {
          current.processing = false;
          current.reportError(error);
        }
      }
      contextFrame += blockSize;
      if ((index + 1) % screenFrameQuanta === 0) {
        await flush();
      }
    }
    await flush();
  };

  const clocked = async (command: Promise<void>): Promise<void> => {
    const state = { settled: false };
    const tracked = command.finally(() => {
      state.settled = true;
    });
    for (
      let quantum = 0;
      !state.settled && quantum < settleQuantumLimit;
      quantum += 1
    ) {
      await run(1);
    }
    return tracked;
  };

  return {
    player: {
      ...player,
      play: async () => clocked(player.play()),
      stop: async () => clocked(player.stop()),
    },
    route,
    store,
    position,
    seeks,
    host,
    toWorklet,
    fromWorklet,
    microphone,
    failWake: (failure) => {
      wakeFailure = failure;
    },
    turnOutput: turn,
    outputClock,
    onPostToWorklet: (type, hook) => {
      onPostToWorklet(type, hook);
    },
    onPostFromWorklet: (type, hook) => {
      onPostFromWorklet(type, hook);
    },
    injectFault: (fault) => {
      faulted = true;
      const { injectFault } = readWorklet().player;
      if (!injectFault) {
        throw new Error('The player takes no fault');
      }
      injectFault(fault);
    },
    breakBoots: (count) => {
      faulted = true;
      brokenBoots = count;
    },
    holdBoots: (count) => {
      faulted = true;
      heldBoots = count;
    },
    postToWorklet: (message) => {
      faulted = true;
      readWorklet().post(message);
    },
    deliverFromWorklet: async (message) => {
      readWorklet().deliver(message);
      await flush();
    },
    hostFrames: () => hostFrames,
    rebuilds: () => rebuilds,
    run,
    frame: async () => {
      await flush();
      for (const callback of animationCallbacks.splice(0)) {
        callback(contextFrame / rate);
      }
      await flush();
    },
    close: () => {
      for (const port of projectPorts) {
        port.close();
      }
      vi.unstubAllGlobals();
      if (!faulted && store.get().statuses.player === 'error') {
        throw new Error('The player failed though the test injected no fault');
      }
    },
  };
};
