import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { nativeEngineChosen } from '../native/bridge.js';
import { type EngineAudioSession } from './engineAudioSession.js';
import { createEngineDevices } from './engineDevices.js';
import { keepOutputWhileListening } from './listeningOutput.js';
import { type CapturedChunkListener } from './timedMicrophone.js';
import { createWebAudioSession } from './web.js';

const openEngineAudioSession = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  onCaptured: CapturedChunkListener,
): EngineAudioSession => {
  const web = createWebAudioSession(getContext, outputClock, onCaptured);
  return nativeEngineChosen() ? createEngineDevices(web) : web;
};

export const createEngineAudioSession = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  onCaptured: CapturedChunkListener,
): EngineAudioSession =>
  keepOutputWhileListening(
    openEngineAudioSession(getContext, outputClock, onCaptured),
    outputClock,
  );
