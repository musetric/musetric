import {
  type PlayerPort,
  type PlayerPortChannel,
} from '../player/protocol.cross.js';

type DirectPort = PlayerPort & { receive: (message: unknown) => void };

const createDirectPort = (
  getOther: () => DirectPort | undefined,
): DirectPort => {
  const waiting: unknown[] = [];
  // eslint-disable-next-line musetric/no-null-literal -- a port starts with no handler, as the DOM's MessagePort does
  let listener: PlayerPort['onmessage'] = null;
  let open = true;

  const deliver = () => {
    if (listener && waiting.length > 0) {
      listener(new MessageEvent('message', { data: waiting.shift() }));
    }
  };

  return {
    postMessage: (message) => {
      if (open) {
        getOther()?.receive(message);
      }
    },
    get onmessage() {
      return listener;
    },
    set onmessage(next) {
      listener = next;
      for (let index = 0; index < waiting.length; index += 1) {
        queueMicrotask(deliver);
      }
    },
    close: () => {
      open = false;
      waiting.length = 0;
    },
    receive: (message) => {
      if (open) {
        waiting.push(message);
        queueMicrotask(deliver);
      }
    },
  };
};

export const createDirectChannel = (): PlayerPortChannel => {
  let port2: DirectPort | undefined = undefined;
  const port1 = createDirectPort(() => port2);
  port2 = createDirectPort(() => port1);
  return { port1, port2 };
};
