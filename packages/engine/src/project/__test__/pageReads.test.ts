import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/stretch';
import { expect, it } from 'vitest';
import { stemTracks } from '../../player/protocol.cross.js';
import { createPageReads } from '../pageReads.worker.js';
import { type StemPageReader } from '../stemPageReaders.worker.js';

const rate = 48000;
const pageCount = 20;
const layout = {
  frameCount: pageCount * rate,
  pageStarts: Array.from({ length: pageCount }, (_, index) => index * rate),
};

const settle = async () => {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }
};

const reader = (): StemPageReader => ({
  open: async () =>
    Promise.resolve({
      frameCount: layout.frameCount,
      channelCount: 1,
      pageStarts: layout.pageStarts,
    }),
  read: async (index, parts) =>
    Promise.resolve({
      id: 0,
      index,
      startFrame: index * rate,
      frameCount: rate,
      samples: parts.samples ? new Float32Array(rate) : undefined,
      mean: parts.mean ? new Float32Array(4) : undefined,
    }),
  close: () => undefined,
  setWanted: () => undefined,
});

it('fails a lead page it does not have once and reads the other tracks', async () => {
  initSync({
    module: readFileSync(
      createRequire(import.meta.url).resolve('@musetric/dsp/stretch.wasm'),
    ),
  });
  const put: number[] = [];
  const failures: unknown[] = [];
  const reads = createPageReads({
    readers: { lead: reader(), backing: reader(), instrumental: reader() },
    layouts: { lead: layout, backing: layout, instrumental: layout },
    takes: [],
    sampleRate: rate,
    putPage: (page) => {
      put.push(page.track);
    },
    dropPages: () => undefined,
    setTakes: () => undefined,
    putLeadPage: () => undefined,
    settled: () => undefined,
    failed: (error) => {
      failures.push(error);
    },
  });
  reads.requestLeadPages([pageCount + 5]);
  reads.requestTarget({ frameIndex: 5 * rate });
  await settle();
  reads.requestTarget({ frameIndex: 6 * rate });
  await settle();
  expect(failures).toHaveLength(1);
  for (const track of Object.values(stemTracks)) {
    expect(put).toContain(track);
  }
  reads.close();
});
