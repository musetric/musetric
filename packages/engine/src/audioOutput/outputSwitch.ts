import { createControlledPromise } from '@musetric/utils';
import { resumeLimitMs } from './outputRest.js';

const whenRunning = async (context: AudioContext) => {
  const running = createControlledPromise<void>();
  const check = () => {
    if (context.state === 'running') {
      running.resolve();
    }
  };
  context.addEventListener('statechange', check);
  const timer = setTimeout(() => {
    running.resolve();
  }, resumeLimitMs);
  check();
  await running.promise;
  clearTimeout(timer);
  context.removeEventListener('statechange', check);
};

export type OutputSwitch = {
  switches: () => boolean;
  run: (context: AudioContext, change: () => Promise<void>) => Promise<void>;
  onSettled: (listener: () => void) => void;
};

export const createOutputSwitch = (): OutputSwitch => {
  const listeners: (() => void)[] = [];
  let pending = 0;

  const settle = () => {
    pending -= 1;
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    switches: () => pending > 0,
    run: async (context, change) => {
      const resumes = pending > 0 || context.state === 'running';
      pending += 1;
      try {
        await change();
      } catch (error) {
        settle();
        throw error;
      }
      if (resumes) {
        void whenRunning(context).then(settle);
      } else {
        settle();
      }
    },
    onSettled: (listener) => {
      listeners.push(listener);
    },
  };
};
