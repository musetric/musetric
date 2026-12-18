import {
  type RecordingInputSettings,
  toAudioDevices,
} from '@musetric/audio/recording';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from './engineAudioSession.js';
import { createHeldMicrophone } from './heldMicrophone.js';
import {
  type CapturedChunkListener,
  createTimedMicrophones,
  readTrackChunks,
} from './timedMicrophone.js';
import {
  askWebMicrophoneAccess,
  canOpenSystemMicrophoneSettings,
  openSystemMicrophoneSettings,
  readWebMicrophoneAccess,
  readWebMicrophoneRefusal,
  subscribeWebMicrophoneAccess,
} from './webAccess.js';

type TrackStats = {
  totalFrames: number;
  averageLatency: number;
};

type TrackWithStats = MediaStreamTrack & {
  stats?: TrackStats;
};

const readMeasuredInputLatency = (track: TrackWithStats) => {
  const { stats } = track;
  if (!stats || stats.totalFrames <= 0 || stats.averageLatency <= 0) {
    return undefined;
  }
  return stats.averageLatency / 1000;
};

const measureWaitMs = 1000;
const measurePollMs = 50;

const waitForInputLatency = async (track: TrackWithStats) => {
  if (!track.stats) {
    return;
  }
  for (
    let waitedMs = 0;
    waitedMs < measureWaitMs && readMeasuredInputLatency(track) === undefined;
    waitedMs += measurePollMs
  ) {
    await new Promise((resolve) => {
      setTimeout(resolve, measurePollMs);
    });
  }
};

const readMediaDevices = (): MediaDevices | undefined =>
  'mediaDevices' in navigator ? navigator.mediaDevices : undefined;

export type CreateWebAudioSessionOptions = {
  getContext: () => AudioContext;
  outputClock: EngineOutputClock;
  onCaptured: CapturedChunkListener;
  onPreparing: (preparing: boolean) => void;
};

export const createWebAudioSession = (
  options: CreateWebAudioSessionOptions,
): EngineAudioSession => {
  const { getContext, outputClock, onCaptured, onPreparing } = options;
  const held = createHeldMicrophone({ getContext, onPreparing });
  const closers = new Map<EngineMicrophone, () => void>();
  const timedMicrophones = createTimedMicrophones(
    getContext,
    outputClock,
    onCaptured,
  );

  return {
    openMicrophone: async (request) => {
      const use = await held.use(request.deviceId);
      const { stream, track } = use;
      const context = getContext();
      const chunks = readTrackChunks(track);
      const timed = chunks
        ? await timedMicrophones.open(chunks).catch((error: unknown) => {
            console.error('Failed to time the microphone', error);
            return undefined;
          })
        : undefined;
      const microphone: EngineMicrophone = {
        getSettings: () => {
          const settings: RecordingInputSettings = track.getSettings();
          return settings;
        },
        getMeasuredInputLatency: () => readMeasuredInputLatency(track),
        whenInputLatencyMeasured: async () =>
          timed ? undefined : waitForInputLatency(track),
        exactRoundTripLatency: timed?.roundTripLatency,
        whenLost: use.whenLost,
        whenSettled: use.whenSettled,
        createSource: () => {
          if (!timed) {
            return context.createMediaStreamSource(stream);
          }
          const source = context.createGain();
          timed.node.connect(source);
          return source;
        },
      };
      closers.set(microphone, () => {
        timed?.close();
        use.release();
      });
      return microphone;
    },
    closeMicrophone: (microphone) => {
      closers.get(microphone)?.();
      closers.delete(microphone);
    },
    keepMicrophone: held.keep,
    enumerateDevices: async () => {
      const mediaDevices = readMediaDevices();
      if (!mediaDevices) {
        return [];
      }
      return toAudioDevices(await mediaDevices.enumerateDevices());
    },
    subscribeDevices: (listener) => {
      const mediaDevices = readMediaDevices();
      mediaDevices?.addEventListener('devicechange', listener);
      return () => {
        mediaDevices?.removeEventListener('devicechange', listener);
      };
    },
    readMicrophoneAccess: readWebMicrophoneAccess,
    askMicrophoneAccess: async (request) =>
      askWebMicrophoneAccess(held, request),
    subscribeMicrophoneAccess: subscribeWebMicrophoneAccess,
    readMicrophoneRefusal: readWebMicrophoneRefusal,
    canOpenMicrophoneSettings: canOpenSystemMicrophoneSettings,
    openMicrophoneSettings: openSystemMicrophoneSettings,
  };
};
