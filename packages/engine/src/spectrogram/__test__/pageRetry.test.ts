import { afterEach, expect, it, vi } from 'vitest';
import { createRecordingSource } from '../recordingSource.worker.js';
import { createTrackPages } from '../trackPages.worker.js';

afterEach(() => vi.restoreAllMocks());

it('retries a failed visible page, and ignores stale failures and replies', () => {
  const pages = createTrackPages({ frameCount: 100, pageStarts: [0] });
  pages.missingFrames(0, 100);
  expect(pages.takeWanted()).toEqual([0]);
  pages.identifyRequests([0], 1);
  expect(pages.fail(0, 1)).toBe(true);
  expect(pages.takeWanted()).toEqual([]);
  pages.missingFrames(0, 100);
  expect(pages.takeWanted()).toEqual([0]);
  pages.identifyRequests([0], 2);
  expect(pages.fail(0, 1)).toBe(false);
  expect(pages.put(0, new Float32Array(100).fill(1), 1)).toBeUndefined();
  expect(pages.missingFrames(0, 100)).toBe(100);
  expect(pages.takeWanted()).toEqual([]);
  expect(pages.put(0, new Float32Array(100).fill(2), 2)).toBeDefined();
  expect(pages.missingFrames(0, 100)).toBe(0);
});

it('backs off after the bounded retry until a still-needed page is requested later', () => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const pages = createTrackPages({ frameCount: 100, pageStarts: [0] });
  for (const id of [1, 2]) {
    pages.missingFrames(0, 100);
    expect(pages.takeWanted()).toEqual([0]);
    pages.identifyRequests([0], id);
    expect(pages.fail(0, id)).toBe(true);
  }
  pages.missingFrames(0, 100);
  expect(pages.takeWanted()).toEqual([]);
  now = 1999;
  pages.missingFrames(0, 100);
  expect(pages.takeWanted()).toEqual([]);
  now = 2000;
  expect(pages.takeWanted()).toEqual([]);
  pages.missingFrames(0, 100);
  expect(pages.takeWanted()).toEqual([0]);
});

it('keeps request identities distinct after a recording source is replaced', () => {
  const source = createRecordingSource();
  const take = {
    key: 'same',
    takeId: 'same',
    songStartFrame: 0,
    tempo: 1,
    transpose: 0,
    octave: 0,
    gainDb: 0,
    frameCount: 100,
    pageStarts: [0],
  };
  source.setTakes({ takes: [take] });
  source.prepare({ from: 0, to: 100 }, 0);
  const [first] = source.takeWanted();
  expect(first).toBeDefined();
  source.clear();
  source.setTakes({ takes: [take] });
  source.prepare({ from: 0, to: 100 }, 0);
  const [second] = source.takeWanted();
  expect(second.requestId).not.toBe(first.requestId);
  expect(source.fail('same', 0, first.requestId)).toBe(false);
  expect(
    source.put('same', 0, new Float32Array(100), first.requestId),
  ).toBeUndefined();
  expect(source.fail('same', 0, second.requestId)).toBe(true);
});
