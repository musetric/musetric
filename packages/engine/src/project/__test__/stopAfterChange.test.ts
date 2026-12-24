import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  activeRecording,
  createTakeHost,
  stemBlobIds,
  takeRate,
} from './takeHost.js';

vi.mock('../../audioRequest/audioRequest.worker.js', () => ({
  getStemBlobIds: async () => Promise.resolve(stemBlobIds),
  getRecordingList: async () =>
    Promise.resolve({ recordings: [activeRecording] }),
  getRecordingPieces: async () => Promise.resolve({ pieces: [] }),
  getRecordingPieceRange: async () => new Promise(() => undefined),
}));

vi.mock('../stemPageReaders.worker.js', () => {
  const reader = {
    open: async () =>
      Promise.resolve({ frameCount: 600 * takeRate, pageStarts: [0] }),
    read: async () => new Promise(() => undefined),
    setWanted: () => undefined,
    close: () => undefined,
  };
  return {
    createStemPageReaders: () => ({
      lead: reader,
      backing: reader,
      instrumental: reader,
    }),
  };
});

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('stops a take at once while the change of its octave waits for the connection', async () => {
  const host = await createTakeHost();
  await host.record('take');
  await host.settle();
  host.sing(100);
  await host.settle();
  await host.drop();

  await host.changeOctave('take', -1);
  await host.stop();

  const answers = host.received.map((message) => message.type);
  expect(answers).toContain('recordingStreamFinished');
  expect(answers).not.toContain('takeChanged');
});
