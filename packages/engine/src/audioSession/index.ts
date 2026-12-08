import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { nativeEngineChosen } from '../native/bridge.js';
import { createAndroidAudioSession, readAndroidMicrophone } from './android.js';
import { createDesktopAudioSession, hasDesktopMicrophone } from './desktop.js';
import { type EngineAudioSession } from './engineAudioSession.js';
import { createEngineDevices } from './engineDevices.js';
import { keepOutputWhileListening } from './listeningOutput.js';
import {
  createNativeAudioSession,
  readNativeMicrophoneHandler,
} from './native.js';
import { type CapturedListeners } from './timedMicrophone.js';
import { createWebAudioSession } from './web.js';

const openEngineAudioSession = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  listeners: CapturedListeners,
): EngineAudioSession => {
  const { onCaptured } = listeners;
  const android = readAndroidMicrophone();
  if (android) {
    return createAndroidAudioSession(
      getContext,
      outputClock,
      android,
      listeners,
    );
  }
  const handler = readNativeMicrophoneHandler();
  if (handler) {
    return createNativeAudioSession(getContext, handler);
  }
  if (hasDesktopMicrophone()) {
    return createDesktopAudioSession(getContext, outputClock, listeners);
  }
  const web = createWebAudioSession(getContext, outputClock, onCaptured);
  return nativeEngineChosen() ? createEngineDevices(web) : web;
};

export const createEngineAudioSession = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  listeners: CapturedListeners,
): EngineAudioSession =>
  keepOutputWhileListening(
    openEngineAudioSession(getContext, outputClock, listeners),
    outputClock,
  );
