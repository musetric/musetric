import { type api } from '@musetric/api';
import { createMessageChannel } from '@musetric/utils/cross/messageChannel';
import { type SongSpan } from '../places/coverage.es.js';
import {
  type LiveTakeStart,
  type PlayerWindow,
} from '../player/protocol.cross.js';
import {
  type HeardRun,
  type HeardTake,
} from '../takeLoudness/protocol.cross.js';
import { type TakeChange, type TakeChangeOutcome } from './takeChange.cross.js';
import { type TakePiece } from './takePiece.cross.js';

export type CapturedPreview = {
  capturedAt: number;
  sampleRate: number;
  samples: Float32Array<ArrayBuffer>;
};

export type TakeRefusal =
  'busy' | 'held' | 'failed' | 'ended' | 'gone' | 'microphone' | 'output';

export type HostedTakeStart = LiveTakeStart & {
  projectId: number;
  sampleRate: number;
};

export type HostedTakeKept = 'recording' | 'unsaved' | 'nothing';

export type HostedTakeEnd = {
  takeId: string;
  kept: HostedTakeKept;
  refusal?: Exclude<TakeRefusal, 'gone'>;
  lostSeconds: number;
};

export type HostedLoopTryStart = LiveTakeStart & { projectId: number };

export type LoopTryStart = LiveTakeStart & { heardLive: boolean };

export type SungLoopTry = {
  startFrame: number;
  samples: Float32Array<ArrayBuffer>;
  played: Float32Array<ArrayBuffer>;
};

export type HostedLoopTryEnd = {
  takeId: string;
  sung?: SungLoopTry;
  refusal?: Exclude<TakeRefusal, 'gone'>;
  lostSeconds: number;
};

export type SettledLoopTry = {
  id: string;
  startFrame: number;
  frameCount: number;
};

export type EngineProjectOutboundMethods = {
  boot: (message: {
    spectrogramPort: MessagePort;
    stretchModule: WebAssembly.Module;
    captureModule: WebAssembly.Module;
    sampleRate: number;
    keepAwake: boolean;
  }) => void;
  connectPlayer: (message: { playerPort: MessagePort }) => void;
  connectPlayhead: (message: { playheadPort: MessagePort }) => void;
  previewLiveTake: (message: CapturedPreview) => void;
  mount: (message: { projectId: number; sampleRate: number }) => void;
  unmount: () => void;
  leavePage: () => void;
  reconnectRealtime: () => void;
  applyRecordings: (message: { recordings: api.recording.Item[] }) => void;
  requestTarget: (message: PlayerWindow) => void;
  startRecordingStream: (message: {
    takeId: string;
    projectId: number;
    sampleRate: number;
    frameCount: number;
    latencyFrameCount: number;
    tempo: number;
    transpose: number;
    octave: number;
    gainDb: number;
    draft: boolean;
    heardLive: boolean;
    port: MessagePort;
  }) => void;
  finishRecordingStream: (message: {
    takeId: string;
    sequence: number;
  }) => void;
  followHostedTake: (message: HostedTakeStart) => void;
  endHostedTake: (message: { takeId: string; kept: HostedTakeKept }) => void;
  followHostedLoopTry: (message: HostedLoopTryStart & LoopTryStart) => void;
  endHostedLoopTry: (message: {
    takeId: string;
    cut: boolean;
    sung?: SungLoopTry;
  }) => void;
  settleLoopTry: (message: { keep: boolean }) => void;
  selectLoopTry: (message: { tryId?: string }) => void;
  deleteLoopTry: (message: { tryId: string }) => void;
  discardLoopTries: () => void;
  insertLoopTry: (message: {
    projectId: number;
    tryId: string;
    sampleRate: number;
    frameCount: number;
  }) => void;
  changeTake: (message: {
    changeId: number;
    projectId: number;
    takeId: string;
    change: TakeChange;
  }) => void;
  layTake: (message: { takeId: string; movedFrames: number }) => void;
  putTakeBack: () => void;
  readTakePiece: (message: { readId: number; takeId: string }) => void;
  readLeadLevel: (message: {
    readId: number;
    span: SongSpan;
    stepSeconds: number;
  }) => void;
  followVoiceWave: (message: { followed: boolean }) => void;
};

export type TryWave = {
  tryId: string;
  startFrame: number;
  pointFrameCount: number;
  firstPoint: number;
  peaks: Float32Array<ArrayBuffer>;
};

export type EngineProjectInboundMethods = {
  booted: () => void;
  bootFailed: (message: { message: string }) => void;
  playerConnected: (message: { mounted: boolean }) => void;
  setState: (message: { status: 'error' }) => void;
  setRealtimeState: (
    message: { status: 'success' } | { status: 'error'; droppedAt: number },
  ) => void;
  realtimeRestored: (message: { cut: boolean }) => void;
  pagesFailing: (message: { failing: boolean }) => void;
  songGone: () => void;
  mounted: (message: { frameCount: number }) => void;
  unmounted: () => void;
  recordingStreamFinished: (message: { takeId: string }) => void;
  takeRefused: (message: { takeId: string; reason: TakeRefusal }) => void;
  takeHeld: (message: { held: boolean }) => void;
  runMoved: (message: { takeId: string; run: number; shift: number }) => void;
  recordingPeaksChanged: (message: {
    recordingId: number;
    startPeakIndex: number;
    peaks: Float32Array<ArrayBuffer>;
  }) => void;
  recordingsChanged: (message: { recordings: api.recording.Item[] }) => void;
  recordingContentChanged: (message: { recordingId: number }) => void;
  recordingWaveChanged: (message: {
    projectId: number;
    recordingId?: number;
  }) => void;
  loopTryHeard: (message: { heard?: HeardRun }) => void;
  takeSung: (message: { heard?: HeardRun }) => void;
  tryWaveChanged: (message: TryWave) => void;
  tryWaveHidden: (message: { tryId: string; inserted: boolean }) => void;
  voiceWaveRead: (message: { peaks: Float32Array<ArrayBuffer> }) => void;
  loopTrySettled: (message: { loopTry?: SettledLoopTry }) => void;
  loopTryInserted: (message: { inserted: boolean }) => void;
  takeHeard: (message: HeardTake) => void;
  takeChanged: (message: {
    changeId: number;
    outcome: TakeChangeOutcome;
  }) => void;
  takePieceRead: (message: { readId: number; piece?: TakePiece }) => void;
  leadLevelRead: (message: {
    readId: number;
    level?: Float32Array<ArrayBuffer>;
  }) => void;
};

export const engineProjectChannel = createMessageChannel<
  EngineProjectInboundMethods,
  EngineProjectOutboundMethods
>({
  inbound: {
    keys: [
      'booted',
      'bootFailed',
      'playerConnected',
      'setState',
      'setRealtimeState',
      'realtimeRestored',
      'pagesFailing',
      'songGone',
      'mounted',
      'unmounted',
      'recordingStreamFinished',
      'takeRefused',
      'takeHeld',
      'runMoved',
      'recordingPeaksChanged',
      'recordingsChanged',
      'recordingContentChanged',
      'recordingWaveChanged',
      'loopTryHeard',
      'takeSung',
      'tryWaveChanged',
      'tryWaveHidden',
      'voiceWaveRead',
      'loopTrySettled',
      'loopTryInserted',
      'takeHeard',
      'takeChanged',
      'takePieceRead',
      'leadLevelRead',
    ],
    transfers: {
      voiceWaveRead: (message) => [message.peaks.buffer],
    },
  },
  outbound: {
    keys: [
      'boot',
      'connectPlayer',
      'connectPlayhead',
      'previewLiveTake',
      'mount',
      'unmount',
      'leavePage',
      'reconnectRealtime',
      'applyRecordings',
      'requestTarget',
      'startRecordingStream',
      'finishRecordingStream',
      'followHostedTake',
      'endHostedTake',
      'followHostedLoopTry',
      'endHostedLoopTry',
      'settleLoopTry',
      'selectLoopTry',
      'deleteLoopTry',
      'discardLoopTries',
      'insertLoopTry',
      'changeTake',
      'layTake',
      'putTakeBack',
      'readTakePiece',
      'readLeadLevel',
      'followVoiceWave',
    ],
    transfers: {
      boot: (message) => [message.spectrogramPort],
      connectPlayer: (message) => [message.playerPort],
      connectPlayhead: (message) => [message.playheadPort],
      previewLiveTake: (message) => [message.samples.buffer],
      startRecordingStream: (message) => [message.port],
      endHostedLoopTry: (message) =>
        message.sung ? [message.sung.samples.buffer] : [],
    },
  },
});
