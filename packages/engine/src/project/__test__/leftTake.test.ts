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

it('leaves the project on the screen connected after its take is stored', async () => {
  const host = await createTakeHost();
  for (const takeId of ['first', 'second']) {
    await host.record(takeId);
    host.sing(1000);
    await host.stop();
    await host.settle();

    expect(host.stored.get(takeId)).toEqual(host.sung(takeId));
    expect(host.openSockets()).toEqual([1]);
  }
});

const noTakeHeld = { type: 'takeHeld', payload: { held: false } };

describe('take of a project that was left', () => {
  it('is stored when the host had not accepted it yet', async () => {
    const host = await createTakeHost();
    await host.record('take');
    host.sing(1000);
    await host.stop();
    await host.close();
    await host.open(2);

    expect(host.openSockets()).toEqual([1, 2]);
    const told = host.received.length;
    await host.settle();

    expect(host.stored.get('take')).toEqual(host.sung('take'));
    expect(host.received.slice(told)).toEqual([noTakeHeld]);
    expect(host.openSockets()).toEqual([2]);
  });

  it('is stored when it was left without Stop', async () => {
    const host = await createTakeHost();
    await host.record('take');
    await host.settle();
    host.sing(1010);
    await host.close();
    await host.stop();
    await host.settle();

    expect(host.stored.get('take')).toEqual(host.sung('take'));
    expect(host.openSockets()).toEqual([]);
  });

  it('is stored once in each of three projects when the host is back', async () => {
    const host = await createTakeHost();
    const takeIds = Array.from({ length: 3 }, (_, index) => `take ${index}`);
    await host.record(takeIds[0]);
    await host.settle();
    host.sing(1000);
    await flushPorts();
    host.serve(5);
    await host.drop();
    host.sing(1000);
    await host.stop();
    for (const [index, takeId] of takeIds.entries()) {
      if (index > 0) {
        await host.close();
        await host.open(index + 1);
        await host.record(takeId);
        host.sing(1000);
        await host.stop();
      }
    }
    await host.close();
    await host.reconnect();
    await host.settle();

    for (const takeId of takeIds) {
      expect(host.stored.get(takeId)).toEqual(host.sung(takeId));
    }
    expect(host.faults).toEqual([]);
    expect(host.refusals()).toEqual([]);
    expect(host.openSockets()).toEqual([]);
  });

  it('goes on over one socket when its project is opened again', async () => {
    const host = await createTakeHost();
    await host.record('first');
    host.sing(1000);
    await host.stop();
    await host.close();
    await host.open(1);
    await host.record('second');
    host.sing(1000);
    await host.stop();
    await host.settle();

    expect(host.sockets).toHaveLength(1);
    expect(host.stored.get('first')).toEqual(host.sung('first'));
    expect(host.stored.get('second')).toEqual(host.sung('second'));
    expect(host.refusals()).toEqual([]);
  });

  it('tells the next project only that no take is held, its own that it was refused', async () => {
    const host = await createTakeHost();
    host.refuseNextStart();
    await host.record('take');
    host.sing(1000);
    await host.stop();
    await host.close();
    await host.open(2);
    const told = host.received.length;
    await host.settle();

    expect(host.received.slice(told)).toEqual([noTakeHeld]);

    await host.close();
    await host.open(1);

    expect(host.refusals()).toEqual([{ takeId: 'take', reason: 'busy' }]);

    await host.close();
    await host.open(1);

    expect(host.refusals()).toHaveLength(1);
  });

  it('tells the next project nothing of its own lost connection', async () => {
    const host = await createTakeHost();
    await host.record('take');
    host.sing(1000);
    await host.stop();
    await host.close();
    await host.open(2);
    const told = host.received.length;
    host.sockets[0].hangUp();
    await host.reconnect();

    expect(host.received.slice(told)).toEqual([]);

    host.sockets[host.sockets.length - 1].hangUp();
    await host.close();
    await host.open(1);

    expect(
      host.received
        .filter((message) => message.type === 'setRealtimeState')
        .map((message) => message.payload?.status),
    ).toEqual(['success', 'success', 'error', 'success']);
  });

  it('is given up when its project was removed', async () => {
    const host = await createTakeHost();
    await host.record('take');
    host.sing(1000);
    await host.stop();
    await host.close();
    await host.remove();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(host.sockets).toHaveLength(1);
  });
});
