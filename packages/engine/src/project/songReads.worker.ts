import { hostRetryDelayMs } from './hostRetry.cross.js';
import {
  createPageReads,
  type PageReads,
  type PageReadsOptions,
} from './pageReads.worker.js';
import { isSongThere, type OpenedSong } from './songCheck.worker.js';

export type SongReadsOptions = Omit<PageReadsOptions, 'failed' | 'settled'> & {
  song: OpenedSong;
  onFailing: (message: { failing: boolean }) => void;
  onGone: () => void;
};

export const createSongReads = (options: SongReadsOptions): PageReads => {
  const { song, onFailing, onGone } = options;
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let failing = false;
  let asking = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;

  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  const ask = async () => {
    timer = undefined;
    asking = true;
    const there = await isSongThere(song, signal);
    asking = false;
    if (there) {
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      reads.readAgain();
    } else if (there === false) {
      lifetime.abort();
      onGone();
    }
  };

  const follow = (nowFailing: boolean) => {
    if (signal.aborted) {
      return;
    }
    if (failing !== nowFailing) {
      failing = nowFailing;
      onFailing({ failing });
    }
    if (!failing) {
      attempt = 0;
      cancel();
      return;
    }
    if (timer === undefined && !asking) {
      timer = setTimeout(() => {
        void ask();
      }, hostRetryDelayMs(attempt));
      attempt += 1;
    }
  };

  const reads = createPageReads({
    ...options,
    failed: (error) => {
      console.error('Failed to read a page of a track', error);
    },
    settled: follow,
  });

  return {
    ...reads,
    close: () => {
      cancel();
      lifetime.abort();
      reads.close();
      if (failing) {
        onFailing({ failing: false });
      }
    },
  };
};
