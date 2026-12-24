import { afterEach, expect, it, vi } from 'vitest';
import { activeRecording, createTakeHost, stemBlobIds } from './takeHost.js';

const audio = vi.hoisted(() => ({
  connectPlayer: vi.fn(() => false),
  mount: vi.fn(async () => Promise.resolve({ frameCount: 0 })),
  setActiveRecording: vi.fn(),
  patchLiveTake: vi.fn(),
  holdTake: vi.fn(),
  reloadRecording: vi.fn(async () => Promise.resolve()),
  requestTarget: vi.fn(),
  unmount: vi.fn(),
}));

vi.mock('../audio.worker.js', () => ({ createProjectAudio: () => audio }));

vi.mock('../../audioRequest/audioRequest.worker.js', () => ({
  getStemBlobIds: async () => Promise.resolve(stemBlobIds),
  getRecordingList: async () =>
    Promise.resolve({ recordings: [activeRecording] }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it('lets a take sound from the page until the host has saved it', async () => {
  const host = await createTakeHost();
  await host.record('take');
  await host.settle();
  host.sing(100);
  host.leaveNextTake();
  await host.stop();
  await host.settle();

  expect(audio.holdTake).toHaveBeenCalledOnce();
  expect(audio.reloadRecording).toHaveBeenCalled();
  expect(audio.reloadRecording).not.toHaveBeenCalledWith('take');

  host.saveLeftTakes();
  await host.settle();

  expect(audio.reloadRecording).toHaveBeenLastCalledWith('take');
});
