import { readDesktopSystem } from '../audioSession/desktopSystem.js';
import { type EngineKindParts } from '../engineKind.js';
import { createNativeAudioOutput } from './audioOutput.js';
import { createNativeAudioThread } from './audioThread.js';
import { createNativeBridge } from './bridge.js';
import { createNativeCalibration } from './calibration.js';
import { createNativeEngineAudioSession } from './microphone.js';
import { createNativeOutputClock } from './outputClock.js';
import { createNativeVoiceLevel } from './voiceLevel.js';

export const createNativeEngineParts = (
  sampleRate: number,
): EngineKindParts => {
  const bridge = createNativeBridge();
  const outputClock = createNativeOutputClock(sampleRate);
  const android = navigator.userAgent.includes('Android');
  const windows = readDesktopSystem() === 'windows';
  return {
    kind: 'native',
    freshSnapshot: bridge.freshSnapshot,
    card: android || windows ? 'page' : 'engine',
    outputClock,
    createAudioOutput: (audioSession) =>
      createNativeAudioOutput(bridge, audioSession.findNativeOutput),
    createAudioThread: () =>
      createNativeAudioThread({ bridge, outputClock, sampleRate }),
    hearThroughEngine: (system, listeners) =>
      createNativeEngineAudioSession(system, bridge, sampleRate, listeners),
    createCalibration: () => createNativeCalibration(bridge),
    createVoiceLevel: () => createNativeVoiceLevel(),
    monitoring: readDesktopSystem() === undefined ? bridge : 'notOnComputer',
    requestTarget: (target) => {
      bridge.target(target.frameIndex, target.loop).catch((error: unknown) => {
        console.error('The native engine did not take the target', error);
      });
    },
  };
};
