import { type EngineKindParts } from '../engineKind.js';
import { createNativeAudioOutput } from './audioOutput.js';
import { createNativeAudioThread } from './audioThread.js';
import { createNativeBridge } from './bridge.js';
import { createNativeOutputClock } from './outputClock.js';

export const createNativeEngineParts = (
  sampleRate: number,
): EngineKindParts => {
  const bridge = createNativeBridge();
  const outputClock = createNativeOutputClock(sampleRate);
  return {
    kind: 'native',
    outputClock,
    createAudioOutput: (audioSession) =>
      createNativeAudioOutput(bridge, audioSession),
    createAudioThread: () =>
      createNativeAudioThread({ bridge, outputClock, sampleRate }),
    requestTarget: (target) => {
      bridge.target(target.frameIndex, target.loop).catch((error: unknown) => {
        console.error('The native engine did not take the target', error);
      });
    },
  };
};
