import {
  createEngineAudioOutput,
  type EngineAudioOutput,
} from './audioOutput/index.js';
import {
  createEngineOutputClock,
  type EngineOutputClock,
} from './audioOutput/outputClock.js';
import {
  type OutputDelaySource,
  readOutputDelaySource,
} from './audioOutput/outputDelay.js';
import { type EngineAudioSession } from './audioSession/engineAudioSession.js';
import { type CalibrationAudio } from './calibration/audio.js';
import { createWorkletCalibration } from './calibration/worklet.js';
import { type CapturedTap } from './measure/capturedTap.js';
import {
  createWorkletAudioThread,
  type OpenAudioThread,
} from './player/audioThread.js';
import { type PlayerWindow } from './player/protocol.cross.js';
import { type CompileStretch } from './player/stretchModule.js';
import { type EngineCard, type EngineKind } from './protocol.cross.js';

export type EngineKindParts = {
  kind: EngineKind;
  card: EngineCard;
  outputClock: EngineOutputClock;
  outputDelaySource?: OutputDelaySource;
  createAudioOutput: (routesOutputBySystem: boolean) => EngineAudioOutput;
  createAudioThread: (
    audioOutput: EngineAudioOutput,
    compileStretch: CompileStretch,
  ) => OpenAudioThread;
  createCalibration: (audioOutput: EngineAudioOutput) => CalibrationAudio;
  requestTarget?: (target: PlayerWindow) => void;
  hearThroughEngine?: (
    system: EngineAudioSession,
    tap?: CapturedTap,
  ) => EngineAudioSession;
};

export const createBrowserEngineParts = (
  getContext: () => AudioContext,
): EngineKindParts => {
  const outputDelaySource = readOutputDelaySource();
  return {
    kind: 'browser',
    card: 'page',
    outputClock: createEngineOutputClock(getContext(), outputDelaySource),
    outputDelaySource,
    createAudioOutput: (routesOutputBySystem) =>
      createEngineAudioOutput(getContext(), routesOutputBySystem),
    createAudioThread: (audioOutput, compileStretch) =>
      createWorkletAudioThread({ getContext, audioOutput, compileStretch }),
    createCalibration: (audioOutput) =>
      createWorkletCalibration({ getContext, audioOutput }),
  };
};
