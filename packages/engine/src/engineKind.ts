import {
  createEngineAudioOutput,
  type EngineAudioOutput,
} from './audioOutput/index.js';
import { readOutputBreakMs } from './audioOutput/outputBreakLimit.js';
import {
  createEngineOutputClock,
  type EngineOutputClock,
} from './audioOutput/outputClock.js';
import {
  type OutputClockBasis,
  readOutputClockBasis,
} from './audioOutput/outputClockBasis.js';
import { readOutputRests } from './audioOutput/outputRest.js';
import { type OutputSwitch } from './audioOutput/outputSwitch.js';
import { type EngineAudioSession } from './audioSession/engineAudioSession.js';
import { type CapturedChunkListener } from './audioSession/timedMicrophone.js';
import { type CalibrationAudio } from './calibration/audio.js';
import { createWorkletCalibration } from './calibration/worklet.js';
import { type MonitoringBridge } from './monitoring/protocol.js';
import { type MonitoringUnavailable } from './monitoring/voiceState.js';
import {
  createWorkletAudioThread,
  type OpenAudioThread,
} from './player/audioThread.js';
import { type PlayerWindow } from './player/protocol.cross.js';
import { type CompileStretch } from './player/stretchModule.js';
import { type EngineCard, type EngineKind } from './protocol.cross.js';
import { type VoiceLevelAudio } from './voiceLevel/audio.js';
import { createWorkletVoiceLevel } from './voiceLevel/worklet.js';

export type EngineKindParts = {
  kind: EngineKind;
  freshSnapshot?: () => boolean | undefined;
  card: EngineCard;
  outputClock: EngineOutputClock;
  outputClockBasis?: OutputClockBasis;
  createAudioOutput: (
    audioSession: EngineAudioSession,
    outputSwitch: OutputSwitch,
  ) => EngineAudioOutput;
  createAudioThread: (
    audioOutput: EngineAudioOutput,
    compileStretch: CompileStretch,
  ) => OpenAudioThread;
  createCalibration: (audioOutput: EngineAudioOutput) => CalibrationAudio;
  createVoiceLevel: (audioOutput: EngineAudioOutput) => VoiceLevelAudio;
  requestTarget?: (target: PlayerWindow) => void;
  hearThroughEngine?: (
    system: EngineAudioSession,
    onCaptured: CapturedChunkListener,
  ) => EngineAudioSession;
  monitoring: MonitoringBridge | MonitoringUnavailable;
};

export const createBrowserEngineParts = (
  getContext: () => AudioContext,
): EngineKindParts => {
  const outputClockBasis = readOutputClockBasis();
  const outputClock = createEngineOutputClock(getContext(), outputClockBasis);
  if (!readOutputRests()) {
    outputClock.keepRunning();
  }
  return {
    kind: 'browser',
    card: 'page',
    outputClock,
    outputClockBasis,
    createAudioOutput: (_audioSession, outputSwitch) =>
      createEngineAudioOutput(getContext(), outputSwitch),
    createAudioThread: (audioOutput, compileStretch) =>
      createWorkletAudioThread({
        getContext,
        audioOutput,
        compileStretch,
        outputBreakMs: readOutputBreakMs(),
      }),
    createCalibration: (audioOutput) =>
      createWorkletCalibration({ getContext, audioOutput }),
    createVoiceLevel: (audioOutput) =>
      createWorkletVoiceLevel({ getContext, audioOutput }),
    monitoring: 'needsApp',
  };
};
