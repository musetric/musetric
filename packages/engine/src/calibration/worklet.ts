import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { compileCapture } from '../audioSession/captureModule.js';
import { type CalibrationAudio } from './audio.js';
import { watchClockLoss } from './clockLoss.js';
import microphoneCalibrationWorkletUrl from './microphone.worklet.ts?worker&url';
import {
  microphoneCalibrationChannel,
  microphoneCalibrationProcessorName,
  type RecordingLatencyCalibrationInboundMethods,
  type RecordingLatencyCalibrationReady,
} from './protocol.cross.js';

const bootTimeoutMs = 2000;
const levelFrames = 1024;

const modulePromises = new WeakMap<AudioContext, Promise<WebAssembly.Module>>();

const loadCalibration = async (
  context: AudioContext,
): Promise<WebAssembly.Module> => {
  let promise = modulePromises.get(context);
  if (!promise) {
    promise = Promise.all([
      compileCapture(),
      context.audioWorklet.addModule(microphoneCalibrationWorkletUrl),
    ])
      .then((loaded) => loaded[0])
      .catch((error: unknown) => {
        modulePromises.delete(context);
        throw error;
      });
    modulePromises.set(context, promise);
  }
  return promise;
};

const readLevel = (analyser: AnalyserNode) => {
  const samples = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const sample of samples) {
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples.length);
};

export type WorkletCalibrationOptions = {
  getContext: () => AudioContext;
  audioOutput: EngineAudioOutput;
};

const bootNode = async (
  options: WorkletCalibrationOptions,
  handlers: Omit<RecordingLatencyCalibrationInboundMethods, 'ready'>,
) => {
  const context = options.getContext();
  await options.audioOutput.play();
  const captureModule = await loadCalibration(context);
  const node = new AudioWorkletNode(
    context,
    microphoneCalibrationProcessorName,
    { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] },
  );
  node.connect(options.audioOutput.getOutputNode());
  const port = microphoneCalibrationChannel.outbound(node.port);
  const release = () => {
    port.methods.release();
    node.disconnect();
    node.port.close();
  };
  const booted = Promise.withResolvers<RecordingLatencyCalibrationReady>();
  const fail: typeof handlers.failed = (failure) => {
    booted.reject(new Error(failure.message));
    handlers.failed(failure);
  };
  port.bindHandlers({ ...handlers, ready: booted.resolve, failed: fail });
  node.onprocessorerror = fail;
  try {
    port.methods.boot({ captureModule });
    const plan = await waitWithTimeout(booted.promise, bootTimeoutMs);
    if (!plan) {
      throw new Error('The calibration did not boot on the audio thread');
    }
    return { node, port, plan, release };
  } catch (error) {
    release();
    throw error;
  }
};

const ignore = () => undefined;

export const createWorkletCalibration = (
  options: WorkletCalibrationOptions,
): CalibrationAudio => {
  let heard: { forget: () => void } | undefined = undefined;
  const forgetHeard = () => {
    heard?.forget();
    heard = undefined;
  };

  return {
    watchLevel: (microphone, onLevel) => {
      const analyser = options.getContext().createAnalyser();
      analyser.fftSize = levelFrames;
      const source = microphone.createSource();
      source.connect(analyser);
      let animationFrame = 0;
      const update = () => {
        onLevel(readLevel(analyser));
        animationFrame = requestAnimationFrame(update);
      };
      update();
      return () => {
        cancelAnimationFrame(animationFrame);
        source.disconnect();
        analyser.disconnect();
        forgetHeard();
      };
    },
    start: async (calibration) => {
      const { microphone, searchOffsetFrameCount, handlers } = calibration;
      forgetHeard();
      let isClockLost = (): boolean => false;
      let isDone = false;
      const done: typeof handlers.done = (message) => {
        isDone = true;
        const lost = message.outcome.kind === 'measured' && isClockLost();
        handlers.done(
          lost ? { ...message, outcome: { kind: 'unsteady' } } : message,
        );
      };
      const { node, port, plan, release } = await bootNode(options, {
        ...handlers,
        done,
        roundBegan: ignore,
        roundOver: ignore,
      });
      const source = microphone.createSource();
      source.connect(node);
      const clock =
        microphone.exactRoundTripLatency === undefined
          ? watchClockLoss(() => options.getContext().currentTime)
          : undefined;
      isClockLost = () => clock?.isLost() ?? false;
      port.methods.start({ searchOffsetFrameCount });
      return {
        plan,
        release: () => {
          clock?.stop();
          source.disconnect();
          if (!isDone) {
            release();
            return;
          }
          node.disconnect();
          heard = {
            forget: () => {
              port.methods.forgetHeard();
              release();
            },
          };
        },
      };
    },
    startRound: async (start, handlers) => {
      const { port, release } = await bootNode(options, {
        ...handlers,
        level: ignore,
        heard: ignore,
        closed: ignore,
        done: ignore,
      });
      port.methods.startRound(start);
      return { release };
    },
  };
};
