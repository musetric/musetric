import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { nativeEngineChosen } from '../native/bridge.js';
import { createAndroidAudioSession, readAndroidMicrophone } from './android.js';
import { createDesktopAudioSession, hasDesktopMicrophone } from './desktop.js';
import { type EngineAudioSession } from './engineAudioSession.js';
import { createEngineDevices } from './engineDevices.js';
import {
  createNativeAudioSession,
  readNativeMicrophoneHandler,
} from './native.js';
import { type CapturedChunkListener } from './timedMicrophone.js';
import { createWebAudioSession } from './web.js';

export const createEngineAudioSession = (
  getContext: () => AudioContext,
  outputClock: EngineOutputClock,
  onCaptured: CapturedChunkListener,
): EngineAudioSession => {
  const android = readAndroidMicrophone();
  if (android) {
    return createAndroidAudioSession(
      getContext,
      outputClock,
      android,
      onCaptured,
    );
  }
  const handler = readNativeMicrophoneHandler();
  if (handler) {
    return createNativeAudioSession(getContext, handler);
  }
  if (hasDesktopMicrophone()) {
    return createDesktopAudioSession(getContext, outputClock, onCaptured);
  }
  const web = createWebAudioSession(getContext, outputClock, onCaptured);
  return nativeEngineChosen() ? createEngineDevices(web) : web;
};
