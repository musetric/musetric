import { isWebKit } from '../common/webKit.js';

const restMs = 30_000;
const readLeadMs = 1000;
export const resumeLimitMs = 5000;

export const readOutputRests = (): boolean => !isWebKit();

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

export type OutputStay = {
  keepRunning: () => () => void;
  rests: () => boolean;
  leave: () => void;
  comeBack: () => void;
};

export type OutputRest = OutputStay & {
  setNeeded: (needed: boolean) => void;
  resume: () => Promise<boolean>;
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
  let away: PromiseWithResolvers<void> | undefined = undefined;
  const wakes = new Set<() => void>();

  const isDue = () =>
    !needed && keepers === 0 && readContext().state === 'running';

  const suspend = (context: AudioContext) => {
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

  const wakeUntilLeft = async (context: AudioContext) => {
    const left = Promise.withResolvers<false>();
    const endWake = () => {
      left.resolve(false);
    };
    wakes.add(endWake);
    try {
      return await Promise.race([
        resumeWithin(context).then(() => true),
        left.promise,
      ]);
    } finally {
      wakes.delete(endWake);
    }
  };

  const resume = async (): Promise<boolean> => {
    const held = away?.promise ?? suspending;
    if (held) {
      await held;
      return resume();
    }
    const context = readContext();
    if (context.state === 'running') {
      return false;
    }
    return (await wakeUntilLeft(context)) || resume();
  };

  const rest = async () => {
    timer = undefined;
    const restTurn = turn;
    await reading;
    if (restTurn === turn && isDue()) {
      suspend(readContext());
    }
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
    resume,
    rests: () => {
      const context = readContext();
      return (
        resting === context &&
        (suspending !== undefined || context.state === 'suspended')
      );
    },
    leave: () => {
      away ??= Promise.withResolvers<void>();
      turn += 1;
      clearTimeout(timer);
      const context = readContext();
      const runs = context.state === 'running' || wakes.size > 0;
      if (runs && !suspending) {
        suspend(context);
      }
      for (const endWake of wakes) {
        endWake();
      }
    },
    comeBack: () => {
      if (!away) {
        return;
      }
      away.resolve();
      away = undefined;
      if (needed || keepers > 0) {
        void resume().catch((error: unknown) => {
          console.error('The output did not wake', error);
        });
      }
    },
    attach,
  };
};
