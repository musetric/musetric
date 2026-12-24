import { afterEach, expect, it, vi } from 'vitest';
import { createStemPageReaders } from '../stemPageReaders.worker.js';
import { stemPagesChannel } from '../stemPages.cross.js';

const rate = 48000;
const missingProjectId = 3;

const masterOf = (projectId: number) => ({
  projectId,
  blobId: 'lead',
  sampleRate: rate,
});

const ports: MessagePort[] = [];

const createReaders = () => {
  vi.stubGlobal('Worker', function createWorker() {
    const { port1, port2 } = new MessageChannel();
    ports.push(port2);
    const { methods, bindHandlers } = stemPagesChannel.inbound(port2);
    bindHandlers({
      open: (message) => {
        const { id, projectId } = message;
        if (projectId === missingProjectId) {
          methods.failed({ id, reason: 'The master is not found' });
          return;
        }
        methods.opened({
          id,
          frameCount: projectId * rate,
          channelCount: 2,
          pageStarts: [0],
        });
      },
      close: () => undefined,
      read: () => undefined,
      setWanted: () => undefined,
      cancel: () => undefined,
    });
    return port1;
  });
  return createStemPageReaders(false);
};

afterEach(() => {
  for (const port of ports.splice(0)) {
    port.close();
  }
  vi.unstubAllGlobals();
});

it('gives an opening its own layout when the one before it opens late', async () => {
  const { lead } = createReaders();
  const leaving = new AbortController();
  const left = lead.open(masterOf(1), leaving.signal);
  leaving.abort();
  const next = lead.open(masterOf(2), new AbortController().signal);

  await expect(left).rejects.toBe(leaving.signal.reason);
  expect((await next).frameCount).toBe(2 * rate);
});

it('opens a master when the one before it fails late', async () => {
  const { lead } = createReaders();
  const leaving = new AbortController();
  const left = lead.open(masterOf(missingProjectId), leaving.signal);
  leaving.abort();
  const { signal } = new AbortController();
  const next = lead.open(masterOf(2), signal);

  await expect(left).rejects.toBe(leaving.signal.reason);
  expect((await next).frameCount).toBe(2 * rate);
  await expect(lead.open(masterOf(missingProjectId), signal)).rejects.toThrow(
    'The master is not found',
  );
});
