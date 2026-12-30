import {
  defaultSpectrogramConfig,
  type SpectrogramColors,
  toStillCourse,
} from '@musetric/spectrogram';
import { type EngineSession, readTransport } from '@musetric/transport';
import { defaultMonitorReverb } from './monitoring/reverb.js';
import { defaultNotesSpan, defaultSpectrumSpan } from './pitchAxis/spans.js';
import { type HeardPiece } from './places/phrases.es.js';
import { type EngineRangeRepeat, type EngineState } from './state.js';

export type EngineOwnState = {
  colors: SpectrogramColors;
  session: EngineSession;
  takeId?: string;
  correctedOutputLatencyFrameCount?: number;
  outputProcessed: boolean;
  correctedOutputProcessed?: boolean;
  delayWatchCount: number;
  delayByHand: boolean;
  sourceGainDb: number;
  leadSpectrogramGainDb: number;
  pictureOpen: boolean;
  recordingPieces?: readonly HeardPiece[];
  droppedTryIds: readonly string[];
  rangeRepeat: EngineRangeRepeat;
  rangeStopFrame?: number;
};

export type EngineStoreState = EngineState & EngineOwnState;

export type EngineSound = Pick<
  EngineState,
  'trackVolumes' | 'audibleTrackVolumes' | 'metronomeEnabled' | 'singerVoice'
>;

export const initialEngineState: EngineStoreState = {
  statuses: {
    project: 'pending',
    realtime: 'pending',
    player: 'pending',
    spectrogram: 'pending',
    waveform: {
      lead: 'pending',
      backing: 'pending',
      instrumental: 'pending',
      recording: 'pending',
    },
  },
  realtimeDown: true,
  colors: defaultSpectrogramConfig.colors,
  spectrogramView: 'notes',
  expandedSpectrumLane: 'none',
  notesCourse: toStillCourse(defaultNotesSpan),
  notesUsualSize: defaultNotesSpan.high - defaultNotesSpan.low,
  notesMostSize: defaultNotesSpan.high - defaultNotesSpan.low,
  spectrumSpan: defaultSpectrumSpan,
  duration: 0,
  session: 'idle',
  motion: 'stopped',
  frozen: false,
  take: 'none',
  transport: readTransport({
    session: 'idle',
    take: 'none',
    motion: 'stopped',
  }),
  takeLostSeconds: 0,
  takeUndelivered: false,
  recordings: [],
  placesSought: false,
  placesJudgedSeconds: 0,
  pictureOpen: false,
  droppedTryIds: [],
  transposeSemitones: 0,
  voiceOctave: 0,
  singerVoice: 'original',
  tempoRatio: 1,
  audioDevices: [],
  outputRunning: false,
  outputStanding: false,
  outputClosed: false,
  outputLatencyFrameCount: 0,
  outputLatencyFloorFrameCount: 0,
  outputProcessed: false,
  delayWatchCount: 0,
  delayByHand: false,
  latencyCorrectionFrameCount: 0,
  inputLatencyFrameCount: 0,
  latencySource: 'estimated',
  latencyConfirmed: false,
  latencyUnheard: false,
  calibrating: false,
  calibrationClicks: [],
  calibrationClickIndex: -1,
  calibrationHeard: [],
  calibrationTones: [],
  calibrationSkippedPairKeys: [],
  microphoneAccess: { status: 'unasked' },
  microphoneAccessBoxOpen: false,
  microphonePreparing: false,
  inputLevel: 0,
  voiceLevel: {
    inputKey: '',
    gainDb: 0,
    asideDb: 0,
    set: false,
    songReachesMicrophone: false,
    refused: false,
    missing: false,
  },
  monitoring: { status: 'off' },
  monitorPercent: 0,
  monitorReverb: defaultMonitorReverb,
  sourceGainDb: 0,
  leadSpectrogramGainDb: defaultSpectrogramConfig.lanes.lead.gainDb,
  trackVolumes: {
    lead: 1,
    backing: 1,
    instrumental: 1,
    recording: 1,
  },
  audibleTrackVolumes: {
    lead: 1,
    backing: 1,
    instrumental: 1,
    recording: 1,
  },
  metronomeEnabled: false,
  metronomeVolume: 0.3,
  metronomeBeats: [],
  metronomeDownbeats: [],
  soundAside: false,
  rangeRepeat: 'cycle',
  loopTries: [],
};
