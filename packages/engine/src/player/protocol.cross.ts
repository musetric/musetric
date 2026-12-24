import { type StemType } from '@musetric/audio/es';
import {
  createMessageChannel,
  createSyncMessageChannel,
} from '@musetric/utils/cross/messageChannel';
import {
  type EmptyPortMethods,
  type MessagePortLike,
} from '@musetric/utils/cross/messagePort';
import {
  type EngineCommandMethods,
  type EngineEventMethods,
  type EngineFault,
  type EngineLatency,
  type EngineMeasured,
  type EnginePlayheadMethods,
  type EngineRange,
} from '../protocol.cross.js';

export const playerProcessorName = 'player-processor';

export type PlayerPort = MessagePortLike & { close: () => void };

export type PlayerPortChannel = { port1: PlayerPort; port2: PlayerPort };

const isTransferred = (port: PlayerPort): port is MessagePort =>
  port instanceof MessagePort;

type BrowserCommandMethods = {
  boot: (message: {
    dataPort: MessagePort;
    playheadPorts: PlayerPort[];
    stretchModule?: WebAssembly.Module;
    outputBreakMs?: number;
  }) => void;
  play: (
    message: Parameters<EngineCommandMethods['play']>[0] & EngineLatency,
  ) => void;
  setOutputClock: (message: { outputOffset: number }) => void;
  startRecording: (
    message: Parameters<EngineCommandMethods['startRecording']>[0] &
      EngineLatency & { notificationPort: MessagePort },
  ) => void;
  unmute: () => void;
  confirmOutput: (message: { sequence: number }) => void;
  measure: (message: { fault?: EngineFault }) => void;
};

export type PlayerOutboundMethods = Omit<
  EngineCommandMethods,
  keyof BrowserCommandMethods
> &
  BrowserCommandMethods;

type BrowserEventMethods = {
  booted: () => void;
  outputBroke: (message: { sinceMs: number }) => void;
  outputReady: (message: { sequence: number; outputFrame: number }) => void;
  recordingFlushed: (message: { sequence: number }) => void;
  measured: (message: Omit<EngineMeasured, 'outputGainDb'>) => void;
};

export type PlayerInboundMethods = Omit<
  EngineEventMethods,
  keyof BrowserEventMethods
> &
  BrowserEventMethods;

export const playerChannel = createSyncMessageChannel<
  PlayerInboundMethods,
  PlayerOutboundMethods
>({
  inbound: {
    keys: [
      'booted',
      'setPlaying',
      'recordingFlushed',
      'recordingPassStarted',
      'recordingPassEnded',
      'loopTurned',
      'mounted',
      'failed',
      'outputClosed',
      'outputBroke',
      'outputReady',
      'measured',
    ],
  },
  outbound: {
    keys: [
      'boot',
      'play',
      'seek',
      'setLatency',
      'setOutputClock',
      'stop',
      'setFrozen',
      'setTransposeSemitones',
      'setVoiceOctave',
      'setTempoRatio',
      'setTrackVolume',
      'setRecordingVolume',
      'setLimiter',
      'setMetronome',
      'setRange',
      'startRecording',
      'flushRecording',
      'moveRun',
      'unmute',
      'confirmOutput',
      'measure',
    ],
    transfers: {
      boot: (message) => [
        message.dataPort,
        ...message.playheadPorts.filter(isTransferred),
      ],
      startRecording: (message) => [message.notificationPort],
    },
  },
});

export const stemTracks: Record<StemType, number> = {
  lead: 0,
  backing: 1,
  instrumental: 2,
};

export type PlayerStemLayout = {
  frameCount: number;
  pageStarts: number[];
};

export type PlayerTakeTrack = PlayerStemLayout & {
  track: number;
  key: string;
  songStartFrame: number;
  movedFrames: number;
  tempo: number;
  transpose: number;
  octave: number;
  gainDb: number;
  correctionDb: number;
  take: number;
  sounding: boolean;
};

export type PlayerTakes = {
  takes: PlayerTakeTrack[];
  residentPageLimit: number;
};

export type PlayerPage = {
  track: number;
  index: number;
  frameCount: number;
  channelCount: number;
  samples: Float32Array<ArrayBuffer>;
};

export type PlayerPageKey = {
  track: number;
  index: number;
};

export type PlayerWindow = {
  frameIndex: number;
  loop?: EngineRange;
};

export type LiveTakeStart = {
  takeId: string;
  tempo: number;
  transpose: number;
  octave: number;
  gainDb: number;
};

export type LiveTakeChunk = {
  startFrame: number;
  offset: number;
  samples: Float32Array<ArrayBuffer>;
};

export type PlayerStemLayouts = Record<StemType, PlayerStemLayout>;

export type PlayerDataMethods = {
  mount: (
    message: PlayerTakes & {
      projectId: number;
      frameCount: number;
      layouts: PlayerStemLayouts;
    },
  ) => void;
  setTakes: (message: PlayerTakes) => void;
  putPage: (message: PlayerPage) => void;
  dropPages: (message: { pages: PlayerPageKey[] }) => void;
  unmount: () => void;
};

export type PlayerDataInboundMethods = {
  requestWindow: (message: PlayerWindow) => void;
  ownPages: () => void;
};

export const playerDataChannel = createSyncMessageChannel<
  PlayerDataInboundMethods,
  PlayerDataMethods
>({
  inbound: {
    keys: ['requestWindow', 'ownPages'],
  },
  outbound: {
    keys: ['mount', 'setTakes', 'putPage', 'dropPages', 'unmount'],
    transfers: {
      putPage: (message) => [message.samples.buffer],
    },
  },
});

export const playheadChannel = createMessageChannel<
  EmptyPortMethods,
  EnginePlayheadMethods
>({
  inbound: {
    keys: [],
  },
  outbound: {
    keys: ['publish'],
  },
});
