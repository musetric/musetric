import { createControlledPromise } from '@musetric/utils';
import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type PlayerAudioThread } from './audioThread.js';

type WaitForAnswer = <Value>(
  answer: Promise<Value>,
) => Promise<Value | undefined>;

export type ThreadAnswers = {
  unlessHalted: WaitForAnswer;
  unlessLeft: WaitForAnswer;
  leavePage: () => void;
};

export const createThreadAnswers = (
  audioThread: Pick<PlayerAudioThread, 'running' | 'watchRunning'>,
  outputClock: Pick<EngineOutputClock, 'rests'>,
): ThreadAnswers => {
  let left = createControlledPromise<undefined>();

  return {
    unlessHalted: async (answer) => {
      const halted = createControlledPromise<undefined>();
      const check = () => {
        if (!audioThread.running() || outputClock.rests()) {
          halted.resolve(undefined);
        }
      };
      const unwatch = audioThread.watchRunning(check);
      check();
      try {
        return await Promise.race([answer, halted.promise]);
      } finally {
        unwatch();
      }
    },
    unlessLeft: async (answer) => Promise.race([answer, left.promise]),
    leavePage: () => {
      left.resolve(undefined);
      left = createControlledPromise<undefined>();
    },
  };
};
