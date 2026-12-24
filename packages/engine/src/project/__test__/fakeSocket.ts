import { vi } from 'vitest';

type Listener = (event: unknown) => void;

export type FakeSocket = {
  projectId: number;
  readyState: number;
  binaryType: string;
  sent: (string | ArrayBuffer)[];
  addEventListener: (type: string, listener: Listener) => void;
  send: (message: string | ArrayBuffer) => void;
  close: () => void;
  open: () => void;
  hangUp: (code?: number) => void;
  receive: (event: object) => void;
};

const createFakeSocket = (url: string): FakeSocket => {
  const listeners = new Map<string, Listener[]>();
  const emit = (type: string, event: object) => {
    for (const listener of listeners.get(type) ?? []) {
      listener(event);
    }
  };
  const socket: FakeSocket = {
    projectId: Number(/project\/(\d+)/.exec(url)?.[1]),
    readyState: WebSocket.CONNECTING,
    binaryType: 'blob',
    sent: [],
    addEventListener: (type, listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    send: (message) => {
      if (socket.readyState === WebSocket.OPEN) {
        socket.sent.push(message);
      }
    },
    close: () => {
      socket.readyState = WebSocket.CLOSING;
      queueMicrotask(() => {
        socket.hangUp(1000);
      });
    },
    open: () => {
      socket.readyState = WebSocket.OPEN;
      emit('open', {});
    },
    hangUp: (code = 1006) => {
      if (socket.readyState !== WebSocket.CLOSED) {
        socket.readyState = WebSocket.CLOSED;
        emit('close', { code });
      }
    },
    receive: (event) => {
      emit('message', { data: JSON.stringify(event) });
    },
  };
  return socket;
};

export const stubSockets = (): FakeSocket[] => {
  const created: FakeSocket[] = [];
  const constructor = function createSocket(url: string) {
    const socket = createFakeSocket(url);
    created.push(socket);
    return socket;
  };
  vi.stubGlobal('self', { location: { href: 'http://127.0.0.1:47205/' } });
  vi.stubGlobal('WebSocket', Object.setPrototypeOf(constructor, WebSocket));
  return created;
};
