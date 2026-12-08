const restMs = 30_000;
const resumeLimitMs = 5000;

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
): OutputRest => {
  let needed = true;
  let keepers = 0;
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  let resting: AudioContext | undefined = undefined;
  let suspending: Promise<void> | undefined = undefined;

  const rest = () => {
    timer = undefined;
    const context = readContext();
    if (needed || keepers > 0 || context.state !== 'running') {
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

  const follow = () => {
    clearTimeout(timer);
    timer = needed || keepers > 0 ? undefined : setTimeout(rest, restMs);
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
