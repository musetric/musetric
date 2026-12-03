const retryMs = 250;
const takeLength = 1_000_000;
const socketUrl = 'ws://127.0.0.1:9336';

declare const musetricMeasureSend: (text: string) => void;

type PageObject = {
  receive: (text: string) => unknown;
  take?: () => unknown;
};

const exposePage = (musetricMeasure: PageObject) => {
  // eslint-disable-next-line musetric/no-global-state -- an inspector protocol reaches the page only through an object of its global scope
  Object.assign(globalThis, { musetricMeasure });
};

export type DriverPort = {
  post: (text: string) => void;
  listen: (receive: (text: string) => void) => void;
};

const createBindingPort = (): DriverPort => ({
  post: (text) => {
    musetricMeasureSend(text);
  },
  listen: (receive) => {
    exposePage({ receive });
  },
});

const createOutboxPort = (): DriverPort => {
  const pageId = crypto.getRandomValues(new Uint32Array(2)).join('.');
  const outbox: string[] = [];
  const take = () => {
    let count = 0;
    for (
      let length = 0;
      count < outbox.length && length < takeLength;
      count += 1
    ) {
      length += outbox[count].length;
    }
    return { pageId, texts: outbox.splice(0, count) };
  };
  return {
    post: (text) => {
      outbox.push(text);
    },
    listen: (receive) => {
      exposePage({
        receive: (text) => {
          receive(text);
          return take();
        },
        take,
      });
    },
  };
};

const createSocketPort = (): DriverPort => {
  let opened: WebSocket | undefined = undefined;
  return {
    post: (text) => {
      opened?.send(text);
    },
    listen: (receive) => {
      const connect = () => {
        const socket = new WebSocket(socketUrl);
        socket.addEventListener('open', () => {
          opened = socket;
        });
        socket.addEventListener('message', (event) => {
          receive(String(event.data));
        });
        socket.addEventListener('close', () => {
          opened = undefined;
          setTimeout(connect, retryMs);
        });
      };
      connect();
    },
  };
};

export const createDriverPort = (): DriverPort => {
  if (import.meta.env.TAURI_ENV_PLATFORM === 'darwin') {
    return createSocketPort();
  }
  if (import.meta.env.TAURI_ENV_PLATFORM === 'ios') {
    return createOutboxPort();
  }
  return createBindingPort();
};
