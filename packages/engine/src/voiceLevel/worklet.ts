import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineAudioOutput } from '../audioOutput/index.js';
import { compileCapture } from '../audioSession/captureModule.js';
import { type VoiceLevelAudio } from './audio.js';
import { type HeardVoice } from './level.js';
import {
  voiceLevelChannel,
  voiceLevelProcessorName,
} from './protocol.cross.js';
import voiceLevelWorkletUrl from './voiceLevel.worklet.ts?worker&url';

const bootTimeoutMs = 2000;
const finishTimeoutMs = 2000;
const unheard =
  'The microphone gave nothing to measure, or the room was not heard before the singing';

const modulePromises = new WeakMap<AudioContext, Promise<WebAssembly.Module>>();

const loadVoiceLevel = async (
  context: AudioContext,
): Promise<WebAssembly.Module> => {
  let promise = modulePromises.get(context);
  if (!promise) {
    promise = Promise.all([
      compileCapture(),
      context.audioWorklet.addModule(voiceLevelWorkletUrl),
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

const known = (rawValue: number) =>
  Number.isNaN(rawValue) ? undefined : rawValue;

const readHeard = (words: number[]): HeardVoice => {
  if (words.length !== 6) {
    throw new Error(unheard);
  }
  const [
    floorDb,
    loudnessDb,
    overFloorDb,
    sungSeconds,
    singingSeconds,
    lostSeconds,
  ] = words;
  return {
    floorDb,
    loudnessDb: known(loudnessDb),
    overFloorDb: known(overFloorDb),
    sungSeconds,
    singingSeconds,
    lostSeconds,
  };
};

export type WorkletVoiceLevelOptions = {
  getContext: () => AudioContext;
  audioOutput: EngineAudioOutput;
};

export const createWorkletVoiceLevel = (
  options: WorkletVoiceLevelOptions,
): VoiceLevelAudio => ({
  takesOutSong: false,
  listen: async (microphone) => {
    const context = options.getContext();
    const captureModule = await loadVoiceLevel(context);
    const source = microphone.createSource();
    const node = new AudioWorkletNode(context, voiceLevelProcessorName, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });
    source.connect(node);
    node.connect(options.audioOutput.getOutputNode());
    const port = voiceLevelChannel.outbound(node.port);
    const release = () => {
      source.disconnect();
      node.disconnect();
      node.port.close();
    };
    const booted = Promise.withResolvers<true>();
    const heard = Promise.withResolvers<HeardVoice>();
    const fail = (error: Error) => {
      booted.reject(error);
      heard.reject(error);
    };
    port.bindHandlers({
      ready: () => {
        booted.resolve(true);
      },
      heard: (message) => {
        try {
          heard.resolve(readHeard(message.words));
        } catch (error) {
          heard.reject(error);
        }
      },
      failed: (failure) => {
        fail(new Error(failure.message));
      },
    });
    node.onprocessorerror = () => {
      fail(new Error('The measure of the voice failed on the audio thread'));
    };
    try {
      port.methods.boot({ captureModule });
      const ready = await waitWithTimeout(booted.promise, bootTimeoutMs);
      if (!ready) {
        throw new Error(
          'The measure of the voice did not boot on the audio thread',
        );
      }
    } catch (error) {
      release();
      throw error;
    }
    return {
      sing: () => {
        port.methods.sing();
      },
      finish: async () => {
        port.methods.finish();
        try {
          const voice = await waitWithTimeout(heard.promise, finishTimeoutMs);
          if (!voice) {
            throw new Error('The measure of the voice did not finish in time');
          }
          return voice;
        } finally {
          release();
        }
      },
    };
  },
});
