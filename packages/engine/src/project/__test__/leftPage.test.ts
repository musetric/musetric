import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeRecording,
  createTakeHost,
  flushPorts,
  stemBlobIds,
} from './takeHost.js';

vi.mock('../../audioRequest/audioRequest.worker.js', () => ({
  getStemBlobIds: async () => Promise.resolve(stemBlobIds),
  getRecordingList: async (projectId: number) =>
    Promise.resolve({ recordings: [{ ...activeRecording, id: projectId }] }),
  getRecordingPieces: async () => new Promise(() => undefined),
  getRecordingPieceRange: async () => new Promise(() => undefined),
}));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a take of a page that is left', () => {
  it.each([
    ['the host records', true],
    ['the host has not answered yet', false],
  ])(
    'reaches it whole with its end when %s, and the socket closes',
    async (_name, answered) => {
      const host = await createTakeHost();
      await host.record('take');
      if (answered) {
        await host.settle();
      }
      host.sing(1010);
      await flushPorts();
      await host.leavePage();

      expect(host.openSockets()).toEqual([]);
      expect(host.sent().at(-1)).toBe('recording.finish');
      host.serve();
      expect(host.stored.get('take')).toEqual(host.sung('take'));
      expect(host.faults).toEqual([]);
    },
  );

  it('reaches it behind the take that is still being saved', async () => {
    const host = await createTakeHost();
    await host.record('first');
    await host.settle();
    host.sing(1000);
    await host.stop();
    await host.record('second');
    host.sing(1010);
    await flushPorts();
    await host.leavePage();
    host.serve();

    expect(host.stored.get('first')).toEqual(host.sung('first'));
    expect(host.stored.get('second')).toEqual(host.sung('second'));
    expect(host.faults).toEqual([]);
  });

  it('is stored when the browser brings the page back, and the next one begins', async () => {
    const host = await createTakeHost();
    await host.record('take');
    await host.settle();
    host.sing(1010);
    await flushPorts();
    await host.leavePage();
    host.serve();
    host.sing(100);
    await host.stop();
    await host.reconnect();
    await host.settle();
    await host.record('next');
    host.sing(1000);
    await host.stop();
    await host.settle();

    expect(host.openSockets()).toEqual([1]);
    expect(host.stored.get('take')?.[0].samples).toEqual(
      host.sung('take')[0].samples.slice(0, 1010),
    );
    expect(host.stored.get('next')).toEqual(host.sung('next'));
    expect(host.faults).toEqual([]);
    expect(host.refusals()).toEqual([]);
    expect(host.restorations()).toEqual([false]);
  });

  it('does not hold up the next one while the host is still asked for it', async () => {
    const host = await createTakeHost();
    await host.record('take');
    await host.settle();
    host.sing(1010);
    await flushPorts();
    await host.leavePage();
    host.serve();
    await host.stop();
    await host.reconnect();
    await host.record('next');
    host.sing(1000);
    await flushPorts();
    expect(host.sent().at(-1)).toBe('recording.resume');

    await host.settle();
    host.sing(500);
    await host.stop();
    await host.settle();
    expect(host.stored.get('take')).toEqual(host.sung('take'));
    expect(host.stored.get('next')).toEqual(host.sung('next'));
    expect(host.faults).toEqual([]);
    expect(host.refusals()).toEqual([]);
  });

  it('ends in the page also when the host has answered before the page stops it', async () => {
    const host = await createTakeHost();
    await host.record('take');
    await host.settle();
    host.sing(1010);
    await flushPorts();
    await host.leavePage();
    host.serve();
    await host.reconnect();
    await host.settle();
    await host.stop();

    expect(host.received.at(-1)).toMatchObject({
      type: 'recordingStreamFinished',
      payload: { takeId: 'take' },
    });
    expect(host.refusals()).toEqual([]);
  });

  it('goes on being sent when its line was out and the page comes back', async () => {
    const host = await createTakeHost();
    await host.record('take');
    await host.settle();
    host.sing(1000);
    await flushPorts();
    await host.settle();
    await host.drop();
    host.sing(500);
    await flushPorts();
    await host.leavePage();
    await host.stop();
    await host.reconnect();
    await host.settle();

    expect(host.stored.get('take')).toEqual(host.sung('take'));
    expect(host.refusals()).toEqual([]);
  });

  it('is no try of a loop: the host hears nothing of that', async () => {
    const host = await createTakeHost();
    await host.record('try', true);
    host.sing(1010);
    await flushPorts();
    await host.leavePage();
    await host.stop();
    await host.reconnect();
    await host.settle();

    expect(host.sent()).toEqual([]);
    expect(host.stored.size).toBe(0);
  });
});
