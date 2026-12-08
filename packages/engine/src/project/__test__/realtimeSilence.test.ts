import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProjectRealtime } from '../realtime.worker.js';
import { type FakeSocket, stubSockets } from './fakeSocket.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const openRealtime = () => {
  const sockets = stubSockets();
  const closes: { code: number; droppedAt: number }[] = [];
  const realtime = createProjectRealtime({
    projectId: 1,
    onOpen: () => undefined,
    onEvent: () => undefined,
    onPacket: () => undefined,
    onClose: (code, droppedAt) => {
      closes.push({ code, droppedAt });
    },
  });
  return { realtime, closes, sockets };
};

const hangOnClose = (socket: FakeSocket) => {
  socket.close = () => {
    socket.readyState = WebSocket.CLOSING;
  };
};

it('gives up a socket the host is silent on for 4 s and connects again', async () => {
  const { realtime, closes, sockets } = openRealtime();
  sockets[0].open();
  await vi.advanceTimersByTimeAsync(3000);
  sockets[0].receive({ type: 'beat' });
  const heardAt = Date.now();
  await vi.advanceTimersByTimeAsync(3999);
  expect(closes).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  expect(closes).toEqual([{ code: 1006, droppedAt: heardAt }]);
  expect(realtime.isOpen()).toBe(false);
  await vi.advanceTimersByTimeAsync(500);
  expect(sockets).toHaveLength(2);
  realtime.close();
});

it('keeps watching the next socket when the silent one closes late', async () => {
  const { realtime, closes, sockets } = openRealtime();
  hangOnClose(sockets[0]);
  sockets[0].open();
  await vi.advanceTimersByTimeAsync(4000);
  await vi.advanceTimersByTimeAsync(500);
  sockets[1].open();
  sockets[0].hangUp(1006);

  await vi.advanceTimersByTimeAsync(4000);

  expect(closes.map((close) => close.code)).toEqual([1006, 1006]);
  expect(sockets[1].readyState).not.toBe(WebSocket.OPEN);
  realtime.close();
});

it('gives up an attempt to connect that does not open in 4 s', async () => {
  const { realtime, closes, sockets } = openRealtime();
  await vi.advanceTimersByTimeAsync(3999);
  expect(closes).toEqual([]);

  await vi.advanceTimersByTimeAsync(1);
  expect(closes.map((close) => close.code)).toEqual([1006]);
  await vi.advanceTimersByTimeAsync(500);
  expect(sockets).toHaveLength(2);
  sockets[1].open();
  expect(realtime.isOpen()).toBe(true);
  realtime.close();
});
