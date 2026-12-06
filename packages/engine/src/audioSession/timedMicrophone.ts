import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { compileCapture } from './captureModule.js';
import {
  timedMicrophoneChannel,
  timedMicrophoneProcessorName,
} from './protocol.cross.js';
import {
  type CapturedChunk,
  createChunkPusher,
  type TimedMicrophonePort,
} from './timedChunkPusher.cross.js';
import timedMicrophoneWorkletUrl from './timedMicrophone.worklet.ts?worker&url';

const readyTimeoutMs = 3000;

type TrackProcessor = {
  readable: ReadableStream<AudioData>;
};

type TrackProcessorConstructor = new (init: {
  track: MediaStreamTrack;
}) => TrackProcessor;

type TrackProcessorWindow = Window & {
  MediaStreamTrackProcessor?: TrackProcessorConstructor;
};

const readTrackProcessor = (): TrackProcessorConstructor | undefined => {
  const target: TrackProcessorWindow = window;
  return target.MediaStreamTrackProcessor;
};

const readMono = (data: AudioData) => {
  const samples = new Float32Array(data.numberOfFrames);
  if (data.numberOfChannels === 1) {
    data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' });
    return samples;
  }
  const plane = new Float32Array(data.numberOfFrames);
  for (
    let planeIndex = 0;
    planeIndex < data.numberOfChannels;
    planeIndex += 1
  ) {
    data.copyTo(plane, { planeIndex, format: 'f32-planar' });
    for (let index = 0; index < plane.length; index += 1) {
      samples[index] += plane[index] / data.numberOfChannels;
    }
  }
  return samples;
};

const pumpChunks = async (
  reader: ReadableStreamDefaultReader<AudioData>,
  push: (chunk: CapturedChunk) => void,
) => {
  for (
    let result = await reader.read();
    !result.done;
    result = await reader.read()
  ) {
    const data = result.value;
    push({
      startMs: data.timestamp / 1000,
      sampleRate: data.sampleRate,
      samples: readMono(data),
    });
    data.close();
  }
};

export type CapturedChunkSource = (
  push: (chunk: CapturedChunk) => void,
) => () => void;

export const readTrackChunks = (
  track: MediaStreamTrack,
): CapturedChunkSource | undefined => {
  const TrackProcessorClass = readTrackProcessor();
  if (!TrackProcessorClass) {
    return undefined;
  }
  return (push) => {
    const reader = new TrackProcessorClass({ track }).readable.getReader();
    void pumpChunks(reader, push).catch((error: unknown) => {
      console.error('Failed to read the microphone', error);
    });
    return () => {
      void reader.cancel();
    };
  };
};

const waitForReady = async (
  node: AudioWorkletNode,
  port: TimedMicrophonePort,
) =>
  new Promise<boolean>((resolve) => {
    const timeout = window.setTimeout(() => {
      resolve(false);
    }, readyTimeoutMs);
    port.bindHandlers({
      ready: () => {
        window.clearTimeout(timeout);
        resolve(true);
      },
    });
    node.onprocessorerror = (event) => {
      console.error(
        'The microphone failed on the audio thread:',
        event.message,
      );
      window.clearTimeout(timeout);
      resolve(false);
    };
  });

export type TimedMicrophoneSource = {
  node: AudioNode;
  roundTripLatency: number;
  close: () => void;
};

export type TimedMicrophones = {
  open: (source: CapturedChunkSource) => Promise<TimedMicrophoneSource>;
};

export type CapturedChunkListener = (chunk: CapturedChunk) => void;

export type CapturedListeners = {
  onCaptured: CapturedChunkListener;
  onMeasured?: CapturedChunkListener;
};

export const createTimedMicrophones = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  onCaptured: CapturedChunkListener,
): TimedMicrophones => {
  let modulePromise: Promise<WebAssembly.Module> | undefined = undefined;
  let moduleContext: AudioContext | undefined = undefined;

  const loadModule = async (context: AudioContext) => {
    if (moduleContext !== context) {
      moduleContext = context;
      modulePromise = undefined;
    }
    modulePromise ??= Promise.all([
      compileCapture(),
      context.audioWorklet.addModule(timedMicrophoneWorkletUrl),
    ])
      .then((loaded) => loaded[0])
      .catch((error: unknown) => {
        modulePromise = undefined;
        throw error;
      });
    return modulePromise;
  };

  return {
    open: async (source) => {
      const context = getContext();
      const captureModule = await loadModule(context);
      const node = new AudioWorkletNode(context, timedMicrophoneProcessorName, {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      const keepAlive = context.createGain();
      keepAlive.gain.value = 0;
      node.connect(keepAlive);
      keepAlive.connect(context.destination);
      const port = timedMicrophoneChannel.outbound(node.port);
      port.methods.boot({ captureModule });
      const ready = waitForReady(node, port);
      let settled = false;
      void outputClock.whenSettled().then(() => {
        settled = true;
      });
      const pusher = createChunkPusher({
        contextSampleRate: context.sampleRate,
        outputClock,
        port,
        isSettled: () => settled,
        now: () => performance.now(),
      });
      const unsubscribe = source((chunk) => {
        onCaptured(chunk);
        pusher.push(chunk);
      });
      const close = () => {
        unsubscribe();
        node.disconnect();
        keepAlive.disconnect();
        node.port.close();
      };

      const roundTripFrameCount = (await ready)
        ? pusher.getRoundTripFrameCount()
        : undefined;
      if (roundTripFrameCount === undefined) {
        close();
        throw new Error('The microphone delivered no timed audio');
      }
      return {
        node,
        roundTripLatency: roundTripFrameCount / context.sampleRate,
        close,
      };
    },
  };
};
