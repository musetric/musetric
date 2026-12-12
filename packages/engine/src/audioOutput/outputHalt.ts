export type OutputHalt = {
  attach: (context: AudioContext) => void;
  haltedSince: (sinceMs: number) => boolean;
};

export const createOutputHalt = (
  initialContext: AudioContext | undefined,
): OutputHalt => {
  let context: AudioContext | undefined = undefined;
  let toldRunning = false;
  let resumedAtMs = 0;

  const attach = (next: AudioContext) => {
    context = next;
    toldRunning = next.state === 'running';
    next.addEventListener('statechange', () => {
      if (context !== next) {
        return;
      }
      toldRunning = next.state === 'running';
      if (toldRunning) {
        resumedAtMs = Date.now();
      }
    });
  };

  if (initialContext) {
    attach(initialContext);
  }

  return {
    attach,
    haltedSince: (sinceMs) =>
      !toldRunning || context?.state !== 'running' || resumedAtMs > sinceMs,
  };
};
