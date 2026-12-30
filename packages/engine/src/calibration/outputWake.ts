import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type EngineAudioSession } from '../audioSession/engineAudioSession.js';
import { openKnownMicrophone } from '../player/microphone.js';

const wakeLimitMs = 15_000;

const wake = async (outputClock: EngineOutputClock) => {
  await outputClock.wake();
  await outputClock.whenSettled();
  return true;
};

export const wakeCalibrationOutput = async (
  outputClock: EngineOutputClock,
): Promise<boolean> =>
  (await waitWithTimeout(wake(outputClock), wakeLimitMs)) ?? false;

export const openRestingOutput = async (
  audioSession: EngineAudioSession,
  microphoneDeviceId: string | undefined,
  rechecked: Promise<void>,
): Promise<boolean> => {
  try {
    const microphone = await openKnownMicrophone(
      audioSession,
      microphoneDeviceId,
    );
    void rechecked.then(() => {
      audioSession.closeMicrophone(microphone);
    });
    return true;
  } catch (error) {
    console.error('The output did not open to tell its delay', error);
    return false;
  }
};
