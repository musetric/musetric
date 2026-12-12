import {
  type AudioDevice,
  type RecordingInputSettings,
} from '@musetric/audio/recording';
import { type EngineOutputVolume, type MicrophoneDenial } from '../state.js';

export type EngineMicrophone = {
  getSettings: () => RecordingInputSettings;
  getMeasuredInputLatency: () => number | undefined;
  whenInputLatencyMeasured: () => Promise<void>;
  exactRoundTripLatency?: number;
  subscribeRoundTrip?: (listener: () => void) => () => void;
  whenLost?: () => Promise<string>;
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

export type NativeInputIds = {
  toNative: (pageId: string | undefined) => string | undefined;
  toPage: (nativeId: string) => string;
};

export type NativeInputAccess = NativePhone & {
  ids?: NativeInputIds;
};

export type EngineAudioSession = {
  openMicrophone: (
    request: EngineMicrophoneRequest,
  ) => Promise<EngineMicrophone>;
  closeMicrophone: (microphone: EngineMicrophone) => void;
  openMeasureCapture?: (sampleRate: number) => Promise<() => void>;
  previewTake?: (recording: boolean) => void;
  enumerateDevices: () => Promise<AudioDevice[]>;
  routesOutputBySystem?: true;
  findNativeOutput?: (deviceId: string) => Promise<string | undefined>;
  subscribeDevices: (listener: () => void) => () => void;
  checkMicrophoneAccess?: () => Promise<boolean>;
  prepareNativeInput?: () => Promise<NativeInputAccess>;
  readOutputVolume?: () => Promise<EngineOutputVolume | undefined>;
  writeOutputVolume?: (volume: number) => Promise<EngineOutputVolume>;
  readMicrophoneDenial: (error: unknown) => MicrophoneDenial | undefined;
  canOpenMicrophoneSettings: (denial: MicrophoneDenial) => boolean;
  openMicrophoneSettings: (denial: MicrophoneDenial) => void;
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
