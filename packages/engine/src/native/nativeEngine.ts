import { readDesktopSystem } from '../audioSession/desktopSystem.js';
import { type EngineKindParts } from '../engineKind.js';
import { createNativeAudioOutput } from './audioOutput.js';
import { createNativeAudioThread } from './audioThread.js';
import { createNativeBridge } from './bridge.js';
import { createNativeCalibration } from './calibration.js';
import { createNativeEngineAudioSession } from './microphone.js';
import { createNativeOutputClock } from './outputClock.js';

export const createNativeEngineParts = (
  sampleRate: number,
): EngineKindParts => {
  const bridge = createNativeBridge();
  const outputClock = createNativeOutputClock(sampleRate);
  return {
    kind: 'native',
    card:
      navigator.userAgent.includes('Android') ||
      readDesktopSystem() === 'windows'
        ? 'page'
        : 'engine',
    outputClock,
    createAudioOutput: (audioSession) =>
      createNativeAudioOutput(bridge, audioSession.findNativeOutput),
    createAudioThread: () =>
      createNativeAudioThread({ bridge, outputClock, sampleRate }),
    hearThroughEngine: (system, tap) =>
      createNativeEngineAudioSession(system, bridge, sampleRate, tap?.push),
    createCalibration: () => createNativeCalibration(bridge),
    monitoring: navigator.userAgent.includes('Android')
      ? bridge
      : 'notOnThisDevice',
    requestTarget: (target) => {
      bridge.target(target.frameIndex, target.loop).catch((error: unknown) => {
        console.error('The native engine did not take the target', error);
      });
    },
  };
};
