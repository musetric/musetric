import { waitWithTimeout } from '@musetric/utils/cross/waitWithTimeout';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';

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
