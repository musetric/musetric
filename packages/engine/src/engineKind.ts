import {
  createEngineAudioOutput,
  type EngineAudioOutput,
} from './audioOutput/index.js';
import {
  createEngineOutputClock,
  type EngineOutputClock,
} from './audioOutput/outputClock.js';
import { type EngineAudioSession } from './audioSession/engineAudioSession.js';
import { type CalibrationAudio } from './calibration/audio.js';
import { createWorkletCalibration } from './calibration/worklet.js';
import { type CapturedTap } from './measure/capturedTap.js';
import { type MonitoringBridge } from './monitoring/protocol.js';
import {
  createWorkletAudioThread,
  type OpenAudioThread,
} from './player/audioThread.js';
import { type PlayerWindow } from './player/protocol.cross.js';
import { type CompileStretch } from './player/stretchModule.js';
import { type EngineCard, type EngineKind } from './protocol.cross.js';
import { type MonitoringUnavailable } from './state.js';

export type EngineKindParts = {
  kind: EngineKind;
  card: EngineCard;
  outputClock: EngineOutputClock;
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
  monitoring: MonitoringBridge | MonitoringUnavailable;
};

export const createBrowserEngineParts = (
  getContext: () => AudioContext,
): EngineKindParts => ({
  kind: 'browser',
  card: 'page',
  outputClock: createEngineOutputClock(getContext()),
  createAudioOutput: (routesOutputBySystem) =>
    createEngineAudioOutput(getContext(), routesOutputBySystem),
  createAudioThread: (audioOutput, compileStretch) =>
    createWorkletAudioThread({ getContext, audioOutput, compileStretch }),
  createCalibration: (audioOutput) =>
    createWorkletCalibration({ getContext, audioOutput }),
  monitoring: 'needsAndroidApp',
});
