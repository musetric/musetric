import { isTauri } from '@tauri-apps/api/core';

const restMs = 30_000;
const readLeadMs = 1000;
export const resumeLimitMs = 5000;

export const readOutputRests = (): boolean => {
  const { userAgent, maxTouchPoints } = navigator;
  const iosDevice =
    /iPhone|iPad/.test(userAgent) ||
    (userAgent.includes('Macintosh') && maxTouchPoints > 1);
  return !(isTauri() && iosDevice);
};

const resumeWithin = async (context: AudioContext) => {
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`The output did not resume in ${resumeLimitMs} ms`));
    }, resumeLimitMs);
  });
  try {
    await Promise.race([context.resume(), limit]);
  } finally {
    clearTimeout(timer);
  }
};

export type OutputRest = {
  setNeeded: (needed: boolean) => void;
  keepRunning: () => () => void;
  resume: () => Promise<boolean>;
  rests: () => boolean;
  attach: (context: AudioContext) => void;
};

export const createOutputRest = (
  readContext: () => AudioContext,
  readAfresh: () => Promise<void>,
): OutputRest => {
  let needed = true;
  let keepers = 0;
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  let reading: Promise<void> | undefined = undefined;
  let resting: AudioContext | undefined = undefined;
  let suspending: Promise<void> | undefined = undefined;

  const isDue = () =>
    !needed && keepers === 0 && readContext().state === 'running';

  const rest = async () => {
    timer = undefined;
    const restTurn = turn;
    await reading;
    const context = readContext();
    if (restTurn !== turn || !isDue()) {
      return;
    }
    resting = context;
    suspending = context
      .suspend()
      .catch((error: unknown) => {
        console.error('The output did not rest', error);
        resting = undefined;
      })
      .finally(() => {
        suspending = undefined;
      });
  };

  const prepare = () => {
    timer = undefined;
    if (!isDue()) {
      return;
    }
    reading = readAfresh().catch((error: unknown) => {
      console.error('The output was not read before its rest', error);
    });
    timer = setTimeout(() => {
      void rest();
    }, readLeadMs);
  };

  const follow = () => {
    turn += 1;
    clearTimeout(timer);
    timer =
      needed || keepers > 0
        ? undefined
        : setTimeout(prepare, restMs - readLeadMs);
  };

  const attach = (context: AudioContext) => {
    context.addEventListener('statechange', () => {
      if (context.state !== 'running' || context !== readContext()) {
        return;
      }
      if (context === resting) {
        resting = undefined;
      }
      follow();
    });
    follow();
  };

  attach(readContext());

  return {
    setNeeded: (next) => {
      needed = next;
      follow();
    },
    keepRunning: () => {
      keepers += 1;
      follow();
      let kept = true;
      return () => {
        if (kept) {
          kept = false;
          keepers -= 1;
          follow();
        }
      };
    },
    resume: async () => {
      await suspending;
      const context = readContext();
      if (context.state === 'running') {
        return false;
      }
      await resumeWithin(context);
      return true;
    },
    rests: () => {
      const context = readContext();
      return (
        resting === context &&
        (suspending !== undefined || context.state === 'suspended')
      );
    },
    attach,
  };
};
