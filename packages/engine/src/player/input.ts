import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineMicrophone } from '../audioSession/engineAudioSession.js';
import { type EngineProject } from '../project/index.js';

export const takeEndTimeoutMs = 2000;

export type TakePlayback = {
  startRecording: (options: {
    frameIndex: number;
    revision: number;
    latencyFrameCount: number;
    inputLatencyFrameCount: number;
    notificationPort: MessagePort;
    pass?: boolean;
  }) => void;
  flushRecording: () => Promise<number>;
};

export type TakeStart = {
  takeId: string;
  projectId: number;
  recordingId?: number;
  sampleRate: number;
  frameCount: number;
  frameIndex: number;
  revision: number;
  latencyFrameCount: number;
  inputLatencyFrameCount: number;
  tempo: number;
  transpose: number;
  octave: number;
  gainDb: number;
  pass: boolean;
  withoutSong?: boolean;
};

export type TakeTargets = {
  project: EngineProject;
  playback: TakePlayback;
  followMicrophone: (failed: () => void) => void;
};

export type ConnectedMicrophone = {
  ready: Promise<void>;
  setGain: (gain: number) => void;
  disconnect: () => void;
};

export type AudioThreadInput = {
  connect: (microphone: EngineMicrophone, gain: number) => ConnectedMicrophone;
  startTake: (
    take: TakeStart,
    targets: TakeTargets,
  ) => Promise<() => Promise<void>>;
  keepLoopTries?: (tryIds: string[]) => void;
};

export const createWorkletInput = (
  context: AudioContext,
  node: AudioNode,
): AudioThreadInput => ({
  connect: (microphone, gain) => {
    const source = microphone.createSource();
    const level = context.createGain();
    level.gain.value = gain;
    source.connect(level);
    level.connect(node);
    return {
      ready: Promise.resolve(),
      setGain: (nextGain) => {
        level.gain.setValueAtTime(nextGain, context.currentTime);
      },
      disconnect: () => {
        level.disconnect(node);
        source.disconnect(level);
        level.disconnect();
      },
    };
  },
  startTake: async (take, targets) => {
    const { project, playback, followMicrophone } = targets;
    const stream = new MessageChannel();
    let ended = false;
    project.startRecordingStream({
      takeId: take.takeId,
      projectId: take.projectId,
      sampleRate: take.sampleRate,
      frameCount: take.frameCount,
      latencyFrameCount: take.latencyFrameCount,
      tempo: take.tempo,
      transpose: take.transpose,
      octave: take.octave,
      gainDb: take.gainDb,
      draft: take.pass,
      port: stream.port1,
    });
    playback.startRecording({
      frameIndex: take.frameIndex,
      revision: take.revision,
      latencyFrameCount: take.latencyFrameCount,
      inputLatencyFrameCount: take.inputLatencyFrameCount,
      notificationPort: stream.port2,
      pass: take.pass,
    });
    followMicrophone(() => {
      if (!ended) {
        project.refuseRecordingStream('microphone');
      }
    });
    return Promise.resolve(async () => {
      ended = true;
      const sequence = await waitWithTimeout(
        playback.flushRecording(),
        takeEndTimeoutMs,
      );
      await project.finishRecordingStream(take.takeId, sequence ?? 0);
    });
  },
});
