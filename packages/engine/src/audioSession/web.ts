import {
  createMicrophoneAudioConstraints,
  type RecordingInputSettings,
  toAudioDevices,
} from '@musetric/audio/recording';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
  setAudioSessionType,
} from './engineAudioSession.js';
import {
  type CapturedChunkListener,
  createTimedMicrophones,
  readTrackChunks,
  type TimedMicrophoneSource,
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

const readMeasuredInputLatency = (stream: MediaStream) => {
  const [track] = stream.getAudioTracks();
  const trackWithStats: TrackWithStats = track;
  const { stats } = trackWithStats;
  if (!stats || stats.totalFrames <= 0 || stats.averageLatency <= 0) {
    return undefined;
  }
  return stats.averageLatency / 1000;
};

const measureWaitMs = 1000;
const measurePollMs = 50;

const waitForInputLatency = async (stream: MediaStream) => {
  const [track] = stream.getAudioTracks();
  const trackWithStats: TrackWithStats = track;
  if (!trackWithStats.stats) {
    return;
  }
  for (
    let waitedMs = 0;
    waitedMs < measureWaitMs && readMeasuredInputLatency(stream) === undefined;
    waitedMs += measurePollMs
  ) {
    await new Promise((resolve) => {
      setTimeout(resolve, measurePollMs);
    });
  }
};

const readMediaDevices = (): MediaDevices | undefined =>
  'mediaDevices' in navigator ? navigator.mediaDevices : undefined;

export const createWebAudioSession = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  onCaptured: CapturedChunkListener,
): EngineAudioSession => {
  const streams = new Map<EngineMicrophone, MediaStream>();
  const timedSources = new Map<EngineMicrophone, TimedMicrophoneSource>();
  const timedMicrophones = createTimedMicrophones(
    getContext,
    outputClock,
    onCaptured,
  );
  let openingStreams = 0;

  const apply = () => {
    setAudioSessionType(
      streams.size + openingStreams > 0 ? 'auto' : 'playback',
    );
  };

  apply();

  return {
    openMicrophone: async (request) => {
      const { deviceId } = request;
      openingStreams += 1;
      apply();
      const context = getContext();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: createMicrophoneAudioConstraints({
            deviceId,
            sampleRate: context.sampleRate,
          }),
        });
        const [track] = stream.getAudioTracks();
        const lost = Promise.withResolvers<string>();
        track.addEventListener(
          'ended',
          () => {
            lost.resolve('The browser ended the microphone');
          },
          { once: true },
        );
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
          getMeasuredInputLatency: () => readMeasuredInputLatency(stream),
          whenInputLatencyMeasured: async () =>
            timed ? undefined : waitForInputLatency(stream),
          exactRoundTripLatency: timed?.roundTripLatency,
          whenLost: async () => lost.promise,
          createSource: () => {
            if (!timed) {
              return context.createMediaStreamSource(stream);
            }
            const source = context.createGain();
            timed.node.connect(source);
            return source;
          },
        };
        streams.set(microphone, stream);
        if (timed) {
          timedSources.set(microphone, timed);
        }
        return microphone;
      } finally {
        openingStreams -= 1;
        apply();
      }
    },
    closeMicrophone: (microphone) => {
      const stream = streams.get(microphone);
      if (!stream) {
        return;
      }
      timedSources.get(microphone)?.close();
      timedSources.delete(microphone);
      for (const track of stream.getTracks()) {
        track.stop();
      }
      streams.delete(microphone);
      apply();
    },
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
    askMicrophoneAccess: askWebMicrophoneAccess,
    subscribeMicrophoneAccess: subscribeWebMicrophoneAccess,
    readMicrophoneRefusal: readWebMicrophoneRefusal,
    canOpenMicrophoneSettings: canOpenSystemMicrophoneSettings,
    openMicrophoneSettings: openSystemMicrophoneSettings,
  };
};
