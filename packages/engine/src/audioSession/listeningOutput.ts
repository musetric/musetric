import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { tryWakeOutput } from '../player/outputWake.js';
import {
  type EngineAudioSession,
  type EngineMicrophone,
} from './engineAudioSession.js';

export const keepOutputWhileListening = (
  session: EngineAudioSession,
  outputClock: Pick<EngineOutputClock, 'keepRunning' | 'wake'>,
): EngineAudioSession => {
  const releases = new Map<EngineMicrophone, () => void>();
  return {
    ...session,
    askMicrophoneAccess: async (request) => {
      void tryWakeOutput(outputClock);
      return session.askMicrophoneAccess(request);
    },
    openMicrophone: async (request) => {
      const release = outputClock.keepRunning();
      try {
        await outputClock.wake();
        const microphone = await session.openMicrophone(request);
        releases.set(microphone, release);
        return microphone;
      } catch (error) {
        release();
        throw error;
      }
    },
    closeMicrophone: (microphone) => {
      session.closeMicrophone(microphone);
      releases.get(microphone)?.();
      releases.delete(microphone);
    },
  };
};
