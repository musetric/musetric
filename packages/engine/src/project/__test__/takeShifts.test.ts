import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeRecording,
  createTakeHost,
  flushPorts,
  stemBlobIds,
  type TakeHost,
} from './takeHost.js';

vi.mock('../../audioRequest/audioRequest.worker.js', () => ({
  getStemBlobIds: async () => Promise.resolve(stemBlobIds),
  getRecordingList: async (projectId: number) =>
    Promise.resolve({ recordings: [{ ...activeRecording, id: projectId }] }),
  getRecordingPieces: async () => new Promise(() => undefined),
  getRecordingPieceRange: async () => new Promise(() => undefined),
}));

const movedRuns = (host: TakeHost) =>
  host.received
    .filter((message) => message.type === 'runMoved')
    .map((message) => message.payload);

const singRun = async (host: TakeHost) => {
  await host.record('take');
  await host.settle();
  host.sing(100);
  await flushPorts();
  await host.settle();
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('take shifts', () => {
  it('tells the writer how far the host moved a run of the take it records', async () => {
    const host = await createTakeHost();
    await singRun(host);
    host.moveRun(0, -3);
    await host.settle();

    expect(movedRuns(host)).toEqual([{ takeId: 'take', run: 0, shift: -3 }]);
    expect(host.faults).toEqual([]);
  });

  it('tells the writer the shifts the host holds when the take resumes', async () => {
    const host = await createTakeHost();
    await singRun(host);
    host.moveRun(0, 4);
    await host.drop();
    await host.reconnect();
    await host.settle();

    expect(movedRuns(host)).toEqual([{ takeId: 'take', run: 0, shift: 4 }]);
    expect(host.faults).toEqual([]);
  });
});
