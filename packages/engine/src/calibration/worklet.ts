import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { compileCapture } from '../audioSession/captureModule.js';
import { type CalibrationAudio } from './audio.js';
import { watchClockLoss } from './clockLoss.js';
import microphoneCalibrationWorkletUrl from './microphone.worklet.ts?worker&url';
import {
  microphoneCalibrationChannel,
  microphoneCalibrationProcessorName,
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

export const createWorkletCalibration = (
  options: WorkletCalibrationOptions,
): CalibrationAudio => ({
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
    };
  },
  start: async (calibration) => {
    const { microphone, searchOffsetFrameCount, handlers } = calibration;
    const context = options.getContext();
    await options.audioOutput.play();
    const captureModule = await loadCalibration(context);
    const node = new AudioWorkletNode(
      context,
      microphoneCalibrationProcessorName,
      { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] },
    );
    const clock =
      microphone.exactRoundTripLatency === undefined
        ? watchClockLoss(() => context.currentTime)
        : undefined;
    const source = microphone.createSource();
    source.connect(node);
    node.connect(options.audioOutput.getOutputNode());

    const port = microphoneCalibrationChannel.outbound(node.port);
    const release = () => {
      clock?.stop();
      port.methods.release();
      source.disconnect();
      node.disconnect();
      node.port.close();
    };
    const booted = Promise.withResolvers<RecordingLatencyCalibrationReady>();
    const fail: typeof handlers.failed = (failure) => {
      booted.reject(new Error(failure.message));
      handlers.failed(failure);
    };
    const done: typeof handlers.done = (message) => {
      const lost = message.outcome.kind === 'measured' && clock?.isLost();
      handlers.done(
        lost ? { ...message, outcome: { kind: 'unsteady' } } : message,
      );
    };
    port.bindHandlers({
      ...handlers,
      ready: booted.resolve,
      done,
      failed: fail,
    });
    node.onprocessorerror = fail;
    try {
      port.methods.boot({ captureModule });
      const plan = await waitWithTimeout(booted.promise, bootTimeoutMs);
      if (!plan) {
        throw new Error('The calibration did not boot on the audio thread');
      }
      port.methods.start({ searchOffsetFrameCount });
      return { plan, release };
    } catch (error) {
      release();
      throw error;
    }
  },
});
