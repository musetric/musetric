import { resumeLimitMs } from './outputRest.js';

const standLimitMs = 200;

export type RenderState = 'renders' | 'starts' | 'stands';

export type OutputRender = {
  restart: (time: number) => void;
  observe: (time: number, nowMs: number) => RenderState;
  stands: () => boolean;
  whenRenders: () => Promise<void>;
  release: () => void;
};

export const createOutputRender = (time: number): OutputRender => {
  let renderedTime = time;
  let renderedAtMs = 0;
  let standing = true;
  const waiters = new Set<() => void>();

  const release = () => {
    for (const finish of [...waiters]) {
      finish();
    }
  };

  return {
    restart: (next) => {
      renderedTime = next;
      standing = true;
    },
    observe: (next, nowMs) => {
      if (next !== renderedTime) {
        const state = standing ? 'starts' : 'renders';
        renderedTime = next;
        renderedAtMs = nowMs;
        standing = false;
        release();
        return state;
      }
      if (nowMs - renderedAtMs >= standLimitMs) {
        standing = true;
      }
      return standing ? 'stands' : 'renders';
    },
    stands: () => standing,
    whenRenders: async () => {
      if (!standing) {
        return;
      }
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined = undefined;
        const finish = () => {
          clearTimeout(timer);
          waiters.delete(finish);
          resolve();
        };
        timer = setTimeout(finish, resumeLimitMs);
        waiters.add(finish);
      });
    },
    release,
  };
};
