import { type api } from '@musetric/api';
import { type StemType } from '@musetric/audio';
import {
  type AudioDevice,
  type AudioOutputKind,
  resolveAudioOutputDevice,
} from '@musetric/audio/recording';
import {
  defaultSpectrogramConfig,
  type SpectrogramExpandedLane,
} from '@musetric/spectrogram';
import { type EngineTransport } from '@musetric/transport';
import { type RecordingLatencyCalibrationClickVerdict } from './calibration/protocol.cross.js';
import { type TakeRefusal } from './project/protocol.cross.js';
import { type EngineRange } from './protocol.cross.js';
import {
  type HeardRun,
  type HeardTake,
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
  spectrogram: PortStatus;
  waveform: WaveformStatuses;
};

export type RecordingLatencySource = 'estimated' | 'manual' | 'calibrated';

export type SpectrogramViewMode = 'notes' | 'spectrum';

export type VoiceOctave = -1 | 0 | 1;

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

export type FrequencyRange = {
  minFrequency: number;
  maxFrequency: number;
};

export type MonitoringRefusal =
  | { kind: 'output'; output: AudioOutputKind }
  | { kind: 'unknownOutput' }
  | { kind: 'late'; delayMs: number; mostMs: number }
  | { kind: 'untimed' }
  | { kind: 'feedback'; couplingDb: number; mostLevel: number }
  | { kind: 'noise'; mostLevel: number }
  | { kind: 'take' }
  | { kind: 'failed'; reason: string };

export type MonitoringUnavailable = 'needsApp' | 'notOnComputer';

export type VoiceLevelState = {
  gainDb: number;
  set: boolean;
  songReachesMicrophone: boolean;
  refused: boolean;
};

export type MonitoringState =
  | { status: 'unavailable'; reason: MonitoringUnavailable }
  | { status: 'off' | 'opening' | 'lost' }
  | { status: 'heard'; delayMs: number }
  | { status: 'muted' | 'refused'; refusal: MonitoringRefusal };

export type RealtimeNotice =
  'unsteady' | 'lost' | 'restoring' | 'restored' | 'cut';

export type AudioOutputChoice = { deviceId: string | undefined };

export type EngineState = {
  statuses: EngineStatuses;
  realtimeDown: boolean;
  realtimeNotice?: RealtimeNotice;
  frameCount?: number;
  spectrogramView: SpectrogramViewMode;
  expandedSpectrumLane: SpectrogramExpandedLane;
  frequencyRanges: Record<SpectrogramViewMode, FrequencyRange>;
  chosenFrequencyRanges: Partial<Record<SpectrogramViewMode, FrequencyRange>>;
  asideSemitones: number;
  viewWindow?: EngineViewWindow;
  duration: number;
  transport: EngineTransport;
  frozen: boolean;
  takeRefusal?: TakeRefusal | 'stopped' | 'unstarted';
  takeLostSeconds: number;
  heardTake?: HeardTake;
  recordings: api.recording.Item[];
  transposeSemitones: number;
  voiceOctave: VoiceOctave;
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
  latencyDevicePairKey?: string;
  calibrating: boolean;
  calibrationClicks: CalibrationClick[];
  calibrationClickIndex: number;
  calibrationLevel: number;
  calibrationHeard: number[];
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
  monitorReverb: number;
  trackVolumes: Record<StemType, number> & {
    recording: number;
  };
  metronomeEnabled: boolean;
  metronomeVolume: number;
  metronomeBeats: number[];
  metronomeDownbeats: number[];
  range?: EngineRange;
  loopTries: LoopTry[];
  loopSelectedTryId?: string;
  loopTryPhase?: LoopTryPhase;
  loopTryLoudness?: HeardRun;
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

const getNoteShiftScale = (
  state: Pick<EngineState, 'transposeSemitones' | 'voiceOctave'>,
) => 2 ** (getNoteShiftSemitones(state) / 12);

type FrequencyRangeState = Pick<
  EngineState,
  | 'frequencyRanges'
  | 'chosenFrequencyRanges'
  | 'asideSemitones'
  | 'spectrogramView'
  | 'transposeSemitones'
  | 'voiceOctave'
>;

export const getFrequencyRange = (
  state: FrequencyRangeState,
): FrequencyRange => {
  const range =
    state.chosenFrequencyRanges[state.spectrogramView] ??
    state.frequencyRanges[state.spectrogramView];
  const scale = getNoteShiftScale(state) * 2 ** (state.asideSemitones / 12);
  return {
    minFrequency: range.minFrequency * scale,
    maxFrequency: range.maxFrequency * scale,
  };
};

export const toStoredFrequencyRange = (
  state: Pick<EngineState, 'transposeSemitones' | 'voiceOctave'>,
  range: FrequencyRange,
): FrequencyRange => {
  const scale = getNoteShiftScale(state);
  return {
    minFrequency: range.minFrequency / scale,
    maxFrequency: range.maxFrequency / scale,
  };
};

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

const notesMaxFrequency = 1100;

export const defaultFrequencyRanges: Record<
  SpectrogramViewMode,
  FrequencyRange
> = {
  notes: {
    minFrequency: defaultSpectrogramConfig.minFrequency,
    maxFrequency: notesMaxFrequency,
  },
  spectrum: {
    minFrequency: defaultSpectrogramConfig.minFrequency,
    maxFrequency: defaultSpectrogramConfig.maxFrequency,
  },
};

export const isPlaying = (state: Pick<EngineState, 'transport'>): boolean =>
  state.transport.playing;

export const isRecording = (state: Pick<EngineState, 'transport'>): boolean =>
  state.transport.recording;

export const isLoopFixed = (
  state: Pick<EngineState, 'loopTries' | 'loopTryPhase'>,
): boolean => state.loopTries.length > 0 || state.loopTryPhase !== undefined;

export const isMonitoring = (state: Pick<EngineState, 'monitoring'>): boolean =>
  state.monitoring.status === 'opening' ||
  state.monitoring.status === 'heard' ||
  state.monitoring.status === 'muted';

const getVoiceRefusal = (
  state: Pick<EngineState, 'monitoring'>,
): MonitoringRefusal['kind'] | undefined => {
  const { monitoring } = state;
  return monitoring.status === 'muted' || monitoring.status === 'refused'
    ? monitoring.refusal.kind
    : undefined;
};

export const canTryVoice = (state: Pick<EngineState, 'monitoring'>): boolean =>
  state.monitoring.status !== 'unavailable' &&
  getVoiceRefusal(state) !== 'output';

const measuredRefusals: readonly (MonitoringRefusal['kind'] | undefined)[] = [
  'unknownOutput',
  'late',
  'untimed',
];

export const canHearVoice = (state: Pick<EngineState, 'monitoring'>): boolean =>
  canTryVoice(state) && !measuredRefusals.includes(getVoiceRefusal(state));

export const isTransportBusy = (
  state: Pick<EngineState, 'transport'>,
): boolean => state.transport.busy;

export const isBuffering = (state: Pick<EngineState, 'transport'>): boolean =>
  state.transport.buffering;
