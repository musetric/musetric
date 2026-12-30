import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FakeSocket } from './fakeSocket.js';
import {
  activeRecording,
  createTakeHost,
  flushPorts,
  stemBlobIds,
} from './takeHost.js';

const audio = vi.hoisted(() => ({
  connectPlayer: vi.fn(() => false),
  mount: vi.fn(async () => Promise.resolve({ frameCount: 0 })),
  setActiveRecording: vi.fn(),
  reconnect: vi.fn(),
  reloadRecording: vi.fn(),
  requestTarget: vi.fn(),
  unmount: vi.fn(),
}));

vi.mock('../audio.worker.js', () => ({ createProjectAudio: () => audio }));

const getStemBlobIds = vi.hoisted(() => vi.fn());

vi.mock('../../audioRequest/audioRequest.worker.js', () => ({
  getStemBlobIds,
  getRecordingList: async () =>
    Promise.resolve({ recordings: [activeRecording] }),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  getStemBlobIds.mockResolvedValue(stemBlobIds);
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('reads the recording again after the connection to the host was lost', async () => {
  const host = await createTakeHost();
  expect(audio.reloadRecording).not.toHaveBeenCalled();

  await host.drop();
  await host.reconnect();

  expect(audio.reloadRecording).toHaveBeenCalledOnce();
});

describe('a socket opened again', () => {
  const states = ['setRealtimeState', 'songGone'];
  const reopen = async () => {
    const host = await createTakeHost();
    getStemBlobIds.mockReturnValue(new Promise(() => undefined));
    await host.drop();
    await vi.advanceTimersByTimeAsync(1000);
    const told = host.received.length;
    const socket = host.sockets[host.sockets.length - 1];
    const hear = async (act: () => void) => {
      act();
      await flushPorts();
      return host.received
        .slice(told)
        .filter((message) => states.includes(message.type))
        .map((message) => message.payload?.status ?? message.type);
    };
    expect(await hear(socket.open)).toEqual([]);
    return { socket, hear };
  };
  const tell = (lead?: string) => ({
    type: 'project.opened',
    stemBlobIds: { ...stemBlobIds, lead },
  });

  it('connects at the word of the host, while a question over HTTP hangs', async () => {
    const { socket, hear } = await reopen();

    const heard = await hear(() => socket.receive(tell(stemBlobIds.lead)));

    expect(heard).toEqual(['success']);
    expect(audio.reloadRecording).toHaveBeenCalledOnce();
  });

  it.each<[string, (socket: FakeSocket) => void]>([
    ['another song', (socket) => socket.receive(tell('another-file'))],
    ['a song without its stems', (socket) => socket.receive(tell())],
    ['no song', (socket) => socket.hangUp(1008)],
  ])('lets the song go when the host has %s', async (_what, answer) => {
    const { socket, hear } = await reopen();

    const heard = await hear(() => answer(socket));

    expect(heard).toEqual(['songGone']);
    expect(audio.reloadRecording).not.toHaveBeenCalled();
  });
});
