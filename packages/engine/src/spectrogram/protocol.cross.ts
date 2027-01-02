import { type SpectrogramConfig } from '@musetric/spectrogram';
import { createMessageChannel } from '@musetric/utils/cross/messageChannel';
import { type PageTimeAnswer } from '../common/pageTime.cross.js';
import { type PitchAxis, type SungPitch } from '../pitchAxis/axis.cross.js';
import { type PitchOpening } from '../pitchAxis/opening.cross.js';
import { type HeardPiece } from '../places/phrases.es.js';
import { type SentStop, type SoundGap } from '../player/playhead.cross.js';
import {
  type PlayerStemLayout,
  type PlayerTakeTrack,
} from '../player/protocol.cross.js';
import { type CrossedEdges } from '../player/recordingPieces.cross.js';
import { type PictureFrames } from './pictureFrames.cross.js';

export type SpectrogramViewWindow = {
  startFrame: number;
  frameCount: number;
};

export type SpectrogramOutboundMethods = {
  boot: (message: {
    dataPort: MessagePort;
    sampleRate: number;
    keepAwake: boolean;
    followPage: boolean;
    visible: boolean;
  }) => void;
  tellPageTime: (message: PageTimeAnswer) => void;
  connectPlayhead: (message: { playheadPort: MessagePort }) => void;
  mount: (message: {
    config: Partial<SpectrogramConfig>;
    axis: PitchAxis;
    opening?: PitchOpening;
    trackProgress: number;
  }) => void;
  unmount: () => void;
  setTrackProgress: (message: {
    trackProgress: number;
    revision: number;
  }) => void;
  setFrameCount: (message: { frameCount: number }) => void;
  setPlaying: (message: { playing: boolean }) => void;
  setPageVisible: (message: { visible: boolean }) => void;
  pageFrame: () => void;
  awaitStop: (message: SentStop) => void;
  followGap: (message: SoundGap) => void;
  updateConfig: (message: { patch: Partial<SpectrogramConfig> }) => void;
  setPitchAxis: (message: { axis: PitchAxis }) => void;
  setPitchOpening: (message: { opening?: PitchOpening }) => void;
  setViewWindow: (message: { window?: SpectrogramViewWindow }) => void;
  readRecordingPitch: (message: { requestId: number }) => void;
};

export type SpectrogramStatus = 'pending' | 'error' | 'success' | 'lost';

export type SpectrogramInboundMethods = {
  askPageTime: (message: { askedAt: number }) => void;
  booted: () => void;
  setState: (message: { status: SpectrogramStatus }) => void;
  setRecordingPieces: (message: { pieces?: HeardPiece[] }) => void;
  recordingPitchRead: (message: {
    requestId: number;
    line?: Float32Array<ArrayBuffer>;
  }) => void;
  singerHeard: (message: SungPitch) => void;
  pictureDrawn: (message: PictureFrames) => void;
};

export const spectrogramChannel = createMessageChannel<
  SpectrogramInboundMethods,
  SpectrogramOutboundMethods
>({
  inbound: {
    keys: [
      'askPageTime',
      'booted',
      'setState',
      'setRecordingPieces',
      'recordingPitchRead',
      'singerHeard',
      'pictureDrawn',
    ],
    transfers: {
      recordingPitchRead: (message) =>
        message.line ? [message.line.buffer] : [],
    },
  },
  outbound: {
    keys: [
      'boot',
      'tellPageTime',
      'connectPlayhead',
      'mount',
      'unmount',
      'setTrackProgress',
      'setFrameCount',
      'setPlaying',
      'setPageVisible',
      'pageFrame',
      'awaitStop',
      'followGap',
      'updateConfig',
      'setPitchAxis',
      'setPitchOpening',
      'setViewWindow',
      'readRecordingPitch',
    ],
    transfers: {
      boot: (message) => [message.dataPort],
      connectPlayhead: (message) => [message.playheadPort],
      mount: (message) =>
        message.config.canvas ? [message.config.canvas] : [],
    },
  },
});

export const spectrogramLeadKey = 'lead';

export type SpectrogramTake = Omit<
  PlayerTakeTrack,
  'track' | 'sounding' | 'correctionDb' | 'movedFrames' | 'take'
> & {
  key: string;
  takeId: string;
  voiceDb?: number;
  crossing?: CrossedEdges;
};

export type SpectrogramTakes = {
  takes: SpectrogramTake[];
  live?: string;
  voicesPending?: boolean;
};

export type SpectrogramPage = {
  key: string;
  index: number;
  requestId?: number;
  samples: Float32Array<ArrayBuffer>;
};

export type SpectrogramDataMethods = {
  mount: (message: SpectrogramTakes & { lead: PlayerStemLayout }) => void;
  setTakes: (message: SpectrogramTakes) => void;
  putPage: (message: SpectrogramPage) => void;
  pageFailed: (message: {
    key: string;
    index: number;
    requestId: number;
  }) => void;
  writeLiveTake: (message: {
    offset: number;
    samples: Float32Array<ArrayBuffer>;
  }) => void;
  setLiveVoice: (message: { ownDb: number }) => void;
  unmount: () => void;
};

export type SpectrogramDataInboundMethods = {
  requestPages: (message: {
    key: string;
    indices: number[];
    requestId?: number;
  }) => void;
};

export const spectrogramDataChannel = createMessageChannel<
  SpectrogramDataInboundMethods,
  SpectrogramDataMethods
>({
  inbound: {
    keys: ['requestPages'],
  },
  outbound: {
    keys: [
      'mount',
      'setTakes',
      'putPage',
      'pageFailed',
      'writeLiveTake',
      'setLiveVoice',
      'unmount',
    ],
    transfers: {
      putPage: (message) => [message.samples.buffer],
      writeLiveTake: (message) => [message.samples.buffer],
    },
  },
});
