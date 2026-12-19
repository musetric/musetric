import {
  type AudioDevice,
  type RecordingInputSettings,
} from '@musetric/audio/recording';
import {
  type EngineOutputVolume,
  type MicrophoneAccess,
  type MicrophoneBlocker,
} from '../state.js';

export type EngineMicrophone = {
  getSettings: () => RecordingInputSettings;
  getMeasuredInputLatency: () => number | undefined;
  whenInputLatencyMeasured: () => Promise<void>;
  exactRoundTripLatency?: number;
  subscribeRoundTrip?: (listener: () => void) => () => void;
  whenLost?: () => Promise<string>;
  whenSettled?: () => Promise<void>;
  outputLatency?: number;
  createSource: () => AudioNode;
};

export type EngineMicrophoneRequest = {
  deviceId?: string;
};

export type NativePhone = {
  model: string;
  builtInIds: string[];
};

export type EngineAudioSession = {
  openMicrophone: (
    request: EngineMicrophoneRequest,
  ) => Promise<EngineMicrophone>;
  closeMicrophone: (microphone: EngineMicrophone) => void;
  keepMicrophone?: () => () => void;
  openMeasureCapture?: (sampleRate: number) => Promise<() => void>;
  previewTake?: (recording: boolean) => void;
  enumerateDevices: () => Promise<AudioDevice[]>;
  findNativeOutput?: (deviceId: string) => Promise<string | undefined>;
  subscribeDevices: (listener: () => void) => () => void;
  prepareNativeInput?: () => Promise<NativePhone>;
  subscribeOutputVolume?: (
    listener: (volume: EngineOutputVolume) => void,
  ) => () => void;
  writeOutputVolume?: (volume: number) => Promise<EngineOutputVolume>;
  readMicrophoneAccess: () => Promise<MicrophoneAccess | undefined>;
  askMicrophoneAccess: (
    request: EngineMicrophoneRequest,
  ) => Promise<MicrophoneAccess | undefined>;
  subscribeMicrophoneAccess: (listener: () => void) => () => void;
  readMicrophoneRefusal: (error: unknown) => MicrophoneBlocker | undefined;
  canOpenMicrophoneSettings: (blocker: MicrophoneBlocker) => boolean;
  openMicrophoneSettings: (blocker: MicrophoneBlocker) => void;
};

export const microphoneAccessDenied = 'microphone-access-denied';

type AudioSessionType = 'auto' | 'playback';

type NavigatorWithAudioSession = Navigator & {
  audioSession?: { type: AudioSessionType };
};

export const setAudioSessionType = (type: AudioSessionType) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  const { audioSession } = navigator as NavigatorWithAudioSession;
  if (audioSession) {
    audioSession.type = type;
  }
};
