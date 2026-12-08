import { type PlayerPort } from './protocol.cross.js';

export const workletStartLimitMs = 5000;

const isMessageOf = (data: unknown, type: string) =>
  data instanceof Object && 'type' in data && data.type === type;

const createNotStarted = () =>
  new MessageEvent('message', {
    data: {
      type: 'failed',
      payload: {
        reason: `The worklet did not start in ${workletStartLimitMs} ms of running output`,
      },
    },
  });

type WorkletOutput = {
  running: () => boolean;
  watchRunning: (listener: () => void) => () => void;
};

export const limitWorkletStart = (
  port: PlayerPort,
  output: WorkletOutput,
): PlayerPort => {
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  let unwatch: (() => void) | undefined = undefined;

  const pause = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  const settle = () => {
    pause();
    unwatch?.();
    unwatch = undefined;
  };

  const expire = () => {
    settle();
    port.onmessage?.(createNotStarted());
  };

  const follow = () => {
    if (!output.running()) {
      pause();
      return;
    }
    timer ??= setTimeout(expire, workletStartLimitMs);
  };

  const limited: PlayerPort = {
    postMessage: (message, transfer = []) => {
      if (isMessageOf(message, 'boot')) {
        settle();
        unwatch = output.watchRunning(follow);
        follow();
      }
      port.postMessage(message, transfer);
    },
    // eslint-disable-next-line musetric/no-null-literal -- a port starts with no handler, as the DOM's MessagePort does
    onmessage: null,
    close: () => {
      settle();
      port.close();
    },
  };

  port.onmessage = (event) => {
    if (isMessageOf(event.data, 'booted')) {
      settle();
    }
    return limited.onmessage?.(event);
  };

  return limited;
};
