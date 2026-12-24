import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { compileCapture } from './captureModule.js';
import { openMicrophoneReader } from './microphoneReader.js';
import {
  timedMicrophoneChannel,
  timedMicrophoneProcessorName,
} from './protocol.cross.js';
import { type CapturedChunk } from './timedChunkPusher.cross.js';
import timedMicrophoneWorkletUrl from './timedMicrophone.worklet.ts?worker&url';

const readyTimeoutMs = 3000;
const trackBufferChunks = 100;

type TrackProcessor = {
  readable: ReadableStream<AudioData>;
};

type TrackProcessorConstructor = new (init: {
  track: MediaStreamTrack;
  maxBufferSize: number;
}) => TrackProcessor;

type TrackProcessorWindow = Window & {
  MediaStreamTrackProcessor?: TrackProcessorConstructor;
};

const readTrackProcessor = (): TrackProcessorConstructor | undefined => {
  const target: TrackProcessorWindow = window;
  return target.MediaStreamTrackProcessor;
};

export type OpenTrackChunks = () => ReadableStream<AudioData>;

export const readTrackChunks = (
  track: MediaStreamTrack,
): OpenTrackChunks | undefined => {
  const TrackProcessorClass = readTrackProcessor();
  return (
    TrackProcessorClass &&
    (() =>
      new TrackProcessorClass({ track, maxBufferSize: trackBufferChunks })
        .readable)
  );
};

const waitForReady = async (
  node: AudioWorkletNode,
  port: ReturnType<typeof timedMicrophoneChannel.outbound<MessagePort>>,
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
  open: (openChunks: OpenTrackChunks) => Promise<TimedMicrophoneSource>;
};

export type CapturedChunkListener = (chunk: CapturedChunk) => void;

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
    open: async (openChunks) => {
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
      const chunks = new MessageChannel();
      port.methods.boot({ captureModule, chunks: chunks.port2 });
      const ready = waitForReady(node, port);
      const reader = openMicrophoneReader({
        readable: openChunks(),
        chunks: chunks.port1,
        contextSampleRate: context.sampleRate,
        outputClock,
        onCaptured,
      });
      const close = () => {
        reader.close();
        node.disconnect();
        keepAlive.disconnect();
        node.port.close();
      };

      const roundTripFrameCount = (await ready)
        ? reader.getRoundTripFrameCount()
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
