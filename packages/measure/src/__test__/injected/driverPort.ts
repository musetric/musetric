import { readDesktopSystem } from '@musetric/engine';
import { isTauri } from '@tauri-apps/api/core';

const retryMs = 250;
const takeLength = 1_000_000;
const sources: string = import.meta.env.frontendMeasureSources;
const socketUrl = `ws://127.0.0.1:9336/?sources=${sources}`;

declare const musetricMeasureSend: ((text: string) => void) | undefined;

export type DriverPort = {
  post: (text: string) => void;
  listen: (receive: (text: string) => void) => void;
};

const createSocketPort = (): DriverPort => {
  let opened: WebSocket | undefined = undefined;
  const connect = (receive: (text: string) => void) => {
    const socket = new WebSocket(socketUrl);
    socket.addEventListener('open', () => {
      opened = socket;
    });
    socket.addEventListener('message', (event) => {
      receive(String(event.data));
    });
    socket.addEventListener('close', () => {
      opened = undefined;
      setTimeout(() => {
        connect(receive);
      }, retryMs);
    });
  };
  return {
    post: (text) => {
      opened?.send(text);
    },
    listen: connect,
  };
};

const createInspectedPort = (): DriverPort => {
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
      if (typeof musetricMeasureSend === 'function') {
        musetricMeasureSend(text);
        return;
      }
      outbox.push(text);
    },
    listen: (receive) => {
      // eslint-disable-next-line musetric/no-global-state -- an inspector protocol reaches the page only through an object of its global scope
      Object.assign(globalThis, {
        musetricMeasure: {
          receive: (text: string) => {
            receive(text);
            return take();
          },
          take,
        },
      });
    },
  };
};

export const createDriverPort = (): DriverPort =>
  isTauri() && readDesktopSystem() === 'macos'
    ? createSocketPort()
    : createInspectedPort();
