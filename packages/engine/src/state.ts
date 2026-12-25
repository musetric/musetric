import { type api } from '@musetric/api';
import { type StemType } from '@musetric/audio';
import {
  type AudioDevice,
  type AudioOutputKind,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import {
  type PitchCourse,
  type PitchSpan,
  type SpectrogramExpandedLane,
} from '@musetric/spectrogram';
import {
  type EngineTake,
  type EngineTransport,
  type PlayerMotion,
} from '@musetric/transport';
import { type RecordingLatencyCalibrationClickVerdict } from './calibration/protocol.cross.js';
import { type SungTake } from './calibration/sungTake.js';
import { type MonitorReverb } from './monitoring/reverb.js';
import { type MonitoringState } from './monitoring/voiceState.js';
import { type PitchGlide } from './pitchAxis/axis.cross.js';
import { type PitchOpening } from './pitchAxis/opening.cross.js';
import { type Place } from './places/place.js';
import { type TakeRefusal } from './project/protocol.cross.js';
import { type EngineRange } from './protocol.cross.js';
import { type SpectrogramStatus } from './spectrogram/protocol.cross.js';
import {
  type HeardRun,
  type HeardTake,
  type TakeShift,
} from './takeLoudness/protocol.cross.js';

export type PortStatus = 'pending' | 'success' | 'error';

export type CalibrationErrorCode =
  | 'preview'
  | 'output'
  | 'outputChanged'
  | 'outputLagGrew'
  | 'calibration'
  | 'noisy'
  | 'quiet'
  | 'unsteady'
  | 'silent';

export type CalibrationClick =
  RecordingLatencyCalibrationClickVerdict | 'pending';

export type MicrophoneBlocker = 'app' | 'system' | 'site';

export type MicrophoneAccess =
  | { status: 'allowed' }
  | { status: 'unasked' }
  | { status: 'blocked'; blocker: MicrophoneBlocker };

export type EngineOutputVolume = {
  volume: number;
  steps: number;
};

export type WaveformStatuses = Record<StemType, PortStatus> & {
  recording: PortStatus;
};

export type EngineStatuses = {
  project: PortStatus;
  realtime: PortStatus;
  player: PortStatus;
  spectrogram: SpectrogramStatus;
  waveform: WaveformStatuses;
};

export type RecordingLatencySource = 'estimated' | 'manual' | 'calibrated';

export type SpectrogramViewMode = 'notes' | 'spectrum';

export type VoiceOctave = -1 | 0 | 1;

export type OctaveHint = {
  octave: Exclude<VoiceOctave, 0>;
  notice?: 'sings' | 'sang' | 'shifted';
};

export type VoiceBeyond = 'above' | 'below';

export type SingerVoice = 'original' | 'shifted';

export type EngineRangeRepeat = 'cycle' | 'once';

export type EngineRangePlay = {
  startFrame?: number;
  stopFrame?: number;
};

export type EngineViewWindow = {
  startFrame: number;
  frameCount: number;
};

export type LoopTry = {
  id: string;
  number: number;
  startFrame: number;
  frameCount: number;
  tempoRatio: number;
};

export type LoopTryPhase = 'armed' | 'writing';

export type LoopTryPlan = {
  startFrame: number;
  sungFrame: number;
};

export type VoiceLevelState = {
  inputKey: string;
  gainDb: number;
  asideDb: number;
  set: boolean;
  sung: boolean;
  songReachesMicrophone: boolean;
  refused: boolean;
  missing: boolean;
};

export type RealtimeNotice =
  'unsteady' | 'lost' | 'restoring' | 'restored' | 'cut' | 'gone';

export type AudioOutputChoice = { deviceId: string | undefined };

export type EngineTrackKey = StemType | 'recording';

export type EngineSolo = {
  range: EngineRange;
  tracks: readonly EngineTrackKey[];
};

export type SongAside = {
  range?: EngineRange;
  rangeRepeat: EngineRangeRepeat;
  loopTries: LoopTry[];
  loopSelectedTryId?: string;
  frameIndex: number;
};

export type EngineState = {
  statuses: EngineStatuses;
  realtimeDown: boolean;
  realtimeNotice?: RealtimeNotice;
  frameCount?: number;
  spectrogramView: SpectrogramViewMode;
  expandedSpectrumLane: SpectrogramExpandedLane;
  notesCourse: PitchCourse;
  notesUsualSize: number;
  notesMostSize: number;
  notesZoom?: number;
  spectrumSpan: PitchSpan;
  chosenSpectrumSpan?: PitchSpan;
  asideSpan?: PitchSpan;
  pitchGlide?: PitchGlide;
  voiceOpening?: PitchOpening;
  voiceBeyond?: VoiceBeyond;
  viewWindow?: EngineViewWindow;
  duration: number;
  transport: EngineTransport;
  take: EngineTake;
  motion: PlayerMotion;
  frozen: boolean;
  takeRefusal?: TakeRefusal | 'stopped' | 'unstarted';
  takeLostSeconds: number;
  takeUndelivered: boolean;
  heardTake?: HeardTake & {
    microphone?: VoiceLevelState;
    songReached: boolean;
  };
  sungLoudness?: HeardRun;
  sungTake?: SungTake;
  takeShift?: TakeShift;
  recordings: api.recording.Item[];
  places?: Place[];
  placesSought: boolean;
  transposeSemitones: number;
  voiceOctave: VoiceOctave;
  octaveHint?: OctaveHint;
  singerVoice: SingerVoice;
  tempoRatio: number;
  microphoneDeviceId?: string;
  audioOutputDeviceId?: string;
  audioOutputChoice?: AudioOutputChoice;
  audioDevices: AudioDevice[];
  outputRunning: boolean;
  outputStanding: boolean;
  outputClosed: boolean;
  outputLatencyFrameCount: number;
  outputLatencyFloorFrameCount: number;
  reportedOutputLatencyFrameCount?: number;
  latencyCorrectionFrameCount: number;
  outputCorrectionFrameCount?: number;
  inputLatencyFrameCount: number;
  timedRoundTripFrameCount?: number;
  latencySource: RecordingLatencySource;
  latencyConfirmed: boolean;
  latencyDevicePairKey?: string;
  latencyUnheard: boolean;
  calibrating: boolean;
  calibrationClicks: CalibrationClick[];
  calibrationClickIndex: number;
  calibrationHeard: (number | undefined)[];
  calibrationError?: CalibrationErrorCode;
  calibrationSkippedPairKeys: string[];
  microphoneAccess: MicrophoneAccess;
  microphoneAccessBoxOpen: boolean;
  microphonePreparing: boolean;
  inputLevel: number;
  leadLoudnessDb?: number;
  voiceLevel: VoiceLevelState;
  monitoring: MonitoringState;
  monitorPercent: number;
  monitorReverb: MonitorReverb;
  trackVolumes: Record<EngineTrackKey, number>;
  audibleTrackVolumes: Record<EngineTrackKey, number>;
  metronomeEnabled: boolean;
  metronomeVolume: number;
  metronomeBeats: number[];
  metronomeDownbeats: number[];
  range?: EngineRange;
  solo?: EngineSolo;
  loopTries: LoopTry[];
  loopSelectedTryId?: string;
  loopTryPhase?: LoopTryPhase;
  loopTryLoudness?: HeardRun;
  songAside?: SongAside;
  soundAside: boolean;
};

type LatencyState = Pick<
  EngineState,
  | 'outputLatencyFrameCount'
  | 'outputLatencyFloorFrameCount'
  | 'reportedOutputLatencyFrameCount'
  | 'latencyCorrectionFrameCount'
  | 'outputCorrectionFrameCount'
  | 'inputLatencyFrameCount'
  | 'timedRoundTripFrameCount'
>;

const getEstimatedOutputLatencyFrameCount = (
  state: Pick<
    LatencyState,
    | 'outputLatencyFrameCount'
    | 'outputLatencyFloorFrameCount'
    | 'reportedOutputLatencyFrameCount'
  >,
): number =>
  Math.max(
    state.outputLatencyFrameCount,
    state.outputLatencyFloorFrameCount,
    state.reportedOutputLatencyFrameCount ?? 0,
  );

export const getOutputLatencyFrameCount = (
  state: Pick<
    LatencyState,
    | 'outputLatencyFrameCount'
    | 'outputLatencyFloorFrameCount'
    | 'reportedOutputLatencyFrameCount'
    | 'outputCorrectionFrameCount'
  >,
): number =>
  state.outputCorrectionFrameCount === undefined
    ? getEstimatedOutputLatencyFrameCount(state)
    : Math.max(
        0,
        state.outputLatencyFrameCount + state.outputCorrectionFrameCount,
      );

export const getInputLatencyFrameCount = (state: LatencyState): number =>
  state.timedRoundTripFrameCount === undefined
    ? state.inputLatencyFrameCount
    : state.timedRoundTripFrameCount - state.outputLatencyFrameCount;

export const getInputShareFrameCount = (state: LatencyState): number =>
  Math.max(
    0,
    getInputLatencyFrameCount(state) + state.latencyCorrectionFrameCount,
  );

export const getInputCorrectionFrameCount = (state: LatencyState): number =>
  getInputShareFrameCount(state) - getInputLatencyFrameCount(state);

export const getRecordingLatencyFrameCount = (state: LatencyState): number =>
  getOutputLatencyFrameCount(state) + getInputShareFrameCount(state);

export const getCalibrationNeeded = (
  state: Pick<
    EngineState,
    'latencySource' | 'latencyDevicePairKey' | 'calibrationSkippedPairKeys'
  >,
): boolean =>
  state.latencySource === 'estimated' &&
  (state.latencyDevicePairKey === undefined ||
    !state.calibrationSkippedPairKeys.includes(state.latencyDevicePairKey));

export const getOutputDeviceId = (
  state: Pick<EngineState, 'audioDevices' | 'audioOutputDeviceId'>,
): string | undefined =>
  resolveAudioOutputDevice(state.audioDevices, {
    explicitDeviceId: state.audioOutputDeviceId,
  })?.deviceId;

export const getOutputKind = (
  state: Pick<EngineState, 'audioDevices' | 'audioOutputDeviceId'>,
): AudioOutputKind | undefined =>
  resolveAudioOutputDevice(state.audioDevices, {
    explicitDeviceId: state.audioOutputDeviceId,
  })?.outputKind;

export const getChosenOutputDeviceId = (
  state: Pick<EngineState, 'audioOutputChoice' | 'audioOutputDeviceId'>,
): string | undefined =>
  state.audioOutputChoice
    ? state.audioOutputChoice.deviceId
    : state.audioOutputDeviceId;

export const getActiveRecording = (
  state: Pick<EngineState, 'recordings'>,
): api.recording.Item | undefined =>
  state.recordings.find((recording) => recording.active);

export const getNoteShiftSemitones = (
  state: Pick<EngineState, 'transposeSemitones' | 'voiceOctave'>,
): number => 12 * state.voiceOctave + state.transposeSemitones;

export const getTrackProgress = (
  frameIndex: number,
  frameCount: number | undefined,
): number => {
  if (!frameCount) return 0;
  return frameIndex / frameCount;
};

export const clampToSong = (
  frameIndex: number,
  frameCount: number | undefined,
): number => Math.max(0, Math.min(frameIndex, frameCount ?? frameIndex));

export const clampToRange = (
  frameIndex: number,
  range: EngineRange | undefined,
): number =>
  range
    ? Math.min(range.toFrame - 1, Math.max(range.fromFrame, frameIndex))
    : frameIndex;

export const isPlaying = (state: Pick<EngineState, 'transport'>): boolean =>
  state.transport.playing;

export const isRecording = (state: Pick<EngineState, 'transport'>): boolean =>
  state.transport.recording;

export const isTakeArming = (state: Pick<EngineState, 'take'>): boolean =>
  state.take === 'arming';

export const isTakeRunning = (state: Pick<EngineState, 'take'>): boolean =>
  state.take === 'recording' || state.take === 'draining';

export const isSongWaiting = (
  state: Pick<EngineState, 'transport' | 'motion'>,
): boolean =>
  isPlaying(state) && isRecording(state) && state.motion === 'stopped';

export const isLoopFixed = (
  state: Pick<EngineState, 'loopTries' | 'loopTryPhase'>,
): boolean => state.loopTries.length > 0 || state.loopTryPhase !== undefined;

export const isCountingIn = (
  state: Pick<EngineState, 'range' | 'loopTryPhase'>,
  clock: number,
): boolean =>
  state.loopTryPhase !== undefined &&
  state.range !== undefined &&
  clock < state.range.fromFrame;

export const isTryWriting = (
  state: Pick<EngineState, 'range' | 'loopTryPhase'>,
  clock: number,
): boolean => state.loopTryPhase !== undefined && !isCountingIn(state, clock);

export const isTakeWriting = (
  state: Pick<EngineState, 'take' | 'range' | 'loopTryPhase'>,
  clock: number,
): boolean => isTakeRunning(state) && !isCountingIn(state, clock);

export const isTransportBusy = (
  state: Pick<EngineState, 'transport'>,
): boolean => state.transport.busy;

export const isBuffering = (state: Pick<EngineState, 'transport'>): boolean =>
  state.transport.buffering;
