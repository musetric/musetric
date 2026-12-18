import { nativeEngineChosen } from '../native/bridge.js';
import { type EngineAudioSession } from './engineAudioSession.js';
import { createEngineDevices } from './engineDevices.js';
import { keepOutputWhileListening } from './listeningOutput.js';
import {
  createWebAudioSession,
  type CreateWebAudioSessionOptions,
} from './web.js';

const openEngineAudioSession = (
  options: CreateWebAudioSessionOptions,
): EngineAudioSession => {
  const web = createWebAudioSession(options);
  return nativeEngineChosen() ? createEngineDevices(web) : web;
};

export const createEngineAudioSession = (
  options: CreateWebAudioSessionOptions,
): EngineAudioSession =>
  keepOutputWhileListening(
    openEngineAudioSession(options),
    options.outputClock,
  );
