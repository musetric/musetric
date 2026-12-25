import { logEngineState } from './engineState.js';
import { logFrames } from './frames.js';
import { logPageLife } from './pageLife.js';
import { logPresses } from './presses.js';

export const keepLog = (): void => {
  logPageLife();
  logPresses();
  logEngineState();
  logFrames();
};
