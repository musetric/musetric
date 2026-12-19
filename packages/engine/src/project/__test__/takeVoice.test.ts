import { afterEach, expect, it, vi } from 'vitest';
import { activeRecording, createTakeHost } from './takeHost.js';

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
  getRecordingList: async () =>
    Promise.resolve({ recordings: [activeRecording] }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

it('asks the host for the voice of the active recording and back', async () => {
  const host = await createTakeHost();

  await host.askVoice(true);
  await host.askVoice(false);

  expect(host.voiceAsks()).toEqual([
    { type: 'recording.voice', recordingId: 1, voice: true },
    { type: 'recording.voice', recordingId: 1, voice: false },
  ]);
});

it('tells the page of a failed separation only for the active recording', async () => {
  const host = await createTakeHost();
  const failures = () =>
    host.received.filter((message) => message.type === 'recordingVoiceFailed');

  await host.failVoice(2);
  expect(failures()).toHaveLength(0);

  await host.failVoice(1);
  expect(failures()).toHaveLength(1);
});
