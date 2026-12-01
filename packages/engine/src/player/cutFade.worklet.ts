export type CutFade = {
  silent: () => boolean;
  rise: (rising: boolean) => void;
  mute: () => void;
};

export type Cuts = {
  fade: CutFade;
  cut: (apply: () => void) => void;
  after: (apply: () => void) => void;
  settle: () => void;
  follow: (ready: boolean) => void;
  flush: () => void;
};

export const createCuts = (fade: CutFade, sounding: () => boolean): Cuts => {
  const queue: (() => void)[] = [];
  const flush = () => {
    fade.mute();
    for (let index = 0; index < queue.length; index += 1) {
      // eslint-disable-next-line musetric/no-audio-thread-allocations -- the queue holds the commands of messages, each run once
      queue[index]();
    }
    queue.length = 0;
  };
  return {
    fade,
    cut: (apply) => {
      if (queue.length === 0 && (!sounding() || fade.silent())) {
        fade.mute();
        apply();
        return;
      }
      queue.push(apply);
      fade.rise(false);
    },
    after: (apply) => {
      if (queue.length === 0) {
        apply();
        return;
      }
      queue.push(apply);
    },
    settle: () => {
      if (queue.length > 0 && (fade.silent() || !sounding())) {
        flush();
      }
    },
    follow: (ready) => {
      fade.rise(ready && queue.length === 0);
    },
    flush,
  };
};
