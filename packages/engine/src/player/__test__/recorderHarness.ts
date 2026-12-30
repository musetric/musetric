import { type EngineOutputClock } from '../../audioOutput/outputClock.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from '../../audioSession/engineAudioSession.js';
import { createStore, type Store } from '../../common/store.js';
import { type EngineStoreState, initialEngineState } from '../../ownState.js';
import { type EngineProject } from '../../project/index.js';
import { createStageRoute } from '../../route/__test__/route.fixtures.js';
import { type EngineRouteRuns } from '../../route/index.js';
import { type AudioThreadInput, createWorkletInput } from '../input.js';
import { type EnginePlayback } from '../playback.js';
import { createEnginePosition } from '../position.js';
import { createEngineRecorder, type EngineRecorder } from '../recorder.js';
import { createEngineSeeks } from '../seeks.js';
import { createEngineStubPlayback } from '../stubPlayback.js';

const noop = (): void => undefined;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const createNode = () => ({ connect: noop, disconnect: noop });

export type RecorderHarness = {
  recorder: EngineRecorder;
  route: EngineRouteRuns;
  finished: number[];
  inputGains: number[];
  pieceGains: number[];
  started: () => number;
  store: Store<EngineStoreState>;
};

export type HarnessSession = (
  microphone: EngineMicrophone,
) => Partial<EngineAudioSession>;

type RecordingStreamOptions = { gainDb: number };

export const createRecorderHarness = (
  playback: Partial<EnginePlayback>,
  createSession: HarnessSession = () => ({}),
  input?: AudioThreadInput,
): RecorderHarness => {
  const microphone: EngineMicrophone = {
    getSettings: () => ({}),
    getMeasuredInputLatency: () => undefined,
    whenInputLatencyMeasured: async () => Promise.resolve(),
    createSource: () => fake<AudioNode>(createNode()),
  };
  const audioSession: EngineAudioSession = {
    openMicrophone: async () => Promise.resolve(microphone),
    closeMicrophone: noop,
    enumerateDevices: async () => Promise.resolve([]),
    subscribeDevices: () => noop,
    readMicrophoneAccess: async () => Promise.resolve({ status: 'allowed' }),
    askMicrophoneAccess: async () => Promise.resolve({ status: 'allowed' }),
    subscribeMicrophoneAccess: () => noop,
    readMicrophoneRefusal: () => undefined,
    canOpenMicrophoneSettings: () => false,
    openMicrophoneSettings: noop,
    ...createSession(microphone),
  };
  const outputClock: EngineOutputClock = {
    read: () => undefined,
    subscribe: () => noop,
    whenSettled: async () => Promise.resolve(),
    whenRead: async () => Promise.resolve(),
    wake: async () => Promise.resolve(),
    setActive: noop,
    keepRunning: () => noop,
    rests: () => false,
    leave: noop,
    comeBack: noop,
    changeOutput: noop,
    readStand: () => undefined,
    attach: noop,
  };
  const finished: number[] = [];
  const inputGains: number[] = [];
  const pieceGains: number[] = [];
  let started = 0;
  const project = fake<EngineProject>({
    startRecordingStream: (options: RecordingStreamOptions) => {
      started += 1;
      pieceGains.push(options.gainDb);
    },
    finishRecordingStream: async (_takeId: string, sequence: number) => {
      finished.push(sequence);
      return Promise.resolve();
    },
    settleLoopTry: async () => Promise.resolve(undefined),
    selectLoopTry: noop,
  });
  const store = createStore<EngineStoreState>(initialEngineState);
  const position = createEnginePosition();
  const enginePlayback = {
    ...createEngineStubPlayback(position),
    ...playback,
  };
  const route = createStageRoute({ store, audioSession });
  const recorder = createEngineRecorder({
    input:
      input ??
      createWorkletInput(
        fake<AudioContext>({
          currentTime: 0,
          createGain: () => ({
            ...createNode(),
            gain: {
              set value(value: number) {
                inputGains.push(value);
              },
              setValueAtTime: (value: number) => {
                inputGains.push(value);
              },
            },
          }),
        }),
        fake<AudioNode>(createNode()),
      ),
    sampleRate: 48000,
    outputClock,
    audioSession,
    route,
    store,
    position,
    seeks: createEngineSeeks(),
    endTake: noop,
    moveTo: noop,
    getProject: () => project,
    getEnginePlayback: () => enginePlayback,
  });
  return {
    recorder,
    route,
    finished,
    inputGains,
    pieceGains,
    started: () => started,
    store,
  };
};
