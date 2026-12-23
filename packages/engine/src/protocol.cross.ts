import { type StemType } from '@musetric/audio/es';
import {
  type PlayerMotion,
  type PlayerRangeRepeat,
  type PlayheadValue,
} from '@musetric/transport';

export type EngineKind = 'browser' | 'native';

export type EngineFeature =
  'monitoring' | 'outputChoice' | 'duplex' | 'recording';

export type EngineCard = 'page' | 'engine';

export type EngineOpened = {
  engine: EngineKind;
  card: EngineCard;
  sampleRate: number;
};

export type EngineRange = {
  fromFrame: number;
  toFrame: number;
};

export type EngineLatency = {
  latencyFrameCount: number;
  inputLatencyFrameCount: number;
};

export type EngineLoopTurn = {
  revision: number;
  fromFrame: number;
  toFrame: number;
  outputFrame: number;
};

export type EngineFault = 'caught' | 'uncaught' | 'trap';

export type EngineMeasure = {
  outputGainDb?: number;
  fault?: EngineFault;
};

export type EngineMeasured = {
  outputGainDb: number;
  underruns: number;
  takeFramesSent: number;
  allocations?: number;
  callbackTimes?: [fromMicroseconds: number, callbacks: number][];
  longestCallbackMicros?: number;
  output?: string;
  inputLostFrames?: number;
  inputOverruns?: number;
  cleaningsStarted?: number;
  cleaningsDone?: number;
};

export type EngineCommandMethods = {
  play: (message: {
    command: number;
    revision: number;
    pauses: number;
  }) => void;
  stop: (message: {
    command: number;
    revision: number;
    frameIndex: number;
  }) => void;
  setFrozen: (message: { command: number; frozen: boolean }) => void;
  seek: (message: {
    command: number;
    frameIndex: number;
    revision: number;
  }) => void;
  setRange: (message: {
    command: number;
    range?: EngineRange;
    repeat: PlayerRangeRepeat;
    stopFrame?: number;
  }) => void;
  setLatency: (message: EngineLatency) => void;
  setTransposeSemitones: (message: { transposeSemitones: number }) => void;
  setVoiceOctave: (message: { voiceOctave: number; shifted: boolean }) => void;
  setTempoRatio: (message: { tempoRatio: number }) => void;
  setTrackVolume: (message: { stemType: StemType; volume: number }) => void;
  setRecordingVolume: (message: { volume: number }) => void;
  setLimiter: (message: { enabled: boolean }) => void;
  setMetronome: (message: {
    beatsInSamples: Int32Array;
    downbeatMask: Uint8Array;
    enabled: boolean;
    volume: number;
  }) => void;
  startRecording: (message: {
    frameIndex: number;
    revision: number;
    pass?: boolean;
  }) => void;
  flushRecording: () => void;
  moveRun: (message: { run: number; shift: number }) => void;
  measure: (message: EngineMeasure) => void;
};

export type EngineEventMethods = {
  setPlaying: (message: {
    command: number;
    playing: boolean;
    motion: PlayerMotion;
    frameIndex: number;
    revision: number;
    positionJump?: true;
    glide?: true;
    pauses: number;
  }) => void;
  loopTurned: (message: EngineLoopTurn) => void;
  outputClosed: () => void;
  mounted: () => void;
  recordingPassStarted: () => void;
  recordingPassEnded: (message: { complete: boolean }) => void;
  recordingFlushed: () => void;
  failed: (message: { reason: string }) => void;
  measured: (message: EngineMeasured) => void;
};

export type EnginePlayheadMethods = {
  publish: (message: PlayheadValue & { command: number }) => void;
};

export type EngineTapChannel = 'command' | 'event' | 'playhead';

export type EngineTapEntry = {
  atMs: number;
  channel: EngineTapChannel;
  type: string;
  message: unknown;
};

export type EngineTapListener = (entry: EngineTapEntry) => void;
