import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activeRecording, createTakeHost, stemBlobIds } from './takeHost.js';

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

vi.mock('../../audioRequest/audioRequest.worker.js', () => ({
  getStemBlobIds: async () => Promise.resolve(stemBlobIds),
  getRecordingList: async () =>
    Promise.resolve({ recordings: [activeRecording] }),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads the recording again after the connection to the host was lost', async () => {
  const host = await createTakeHost();
  expect(audio.reloadRecording).not.toHaveBeenCalled();

  await host.drop();
  await host.reconnect();

  expect(audio.reloadRecording).toHaveBeenCalledOnce();
});
