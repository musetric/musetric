import { describe, expect, it } from 'vitest';
import { readRecordingPacket } from '../recordingStream.worker.js';
import { createTakePages } from '../takePages.worker.js';

const fadeFrames = 256;

const run = (startFrame: number, frameCount: number, sample: number) => ({
  startFrame,
  offset: 0,
  samples: new Float32Array(frameCount).fill(sample),
});

describe('take pages', () => {
  it('fades a run out where a later run of the take lands on it', () => {
    const pages = createTakePages(1000, 1);
    pages.push(run(0, 1024, 0.5));
    pages.push(run(600, 512, 0.25));

    const earlier = pages.read(0, 0, 1024);

    const fading = earlier.subarray(600 - fadeFrames, 600);
    expect(earlier.subarray(0, 600 - fadeFrames).every((x) => x === 0.5)).toBe(
      true,
    );
    expect(fading[0]).toBeCloseTo(0.5, 4);
    expect(fading.at(-1)).toBeCloseTo(0, 4);
    expect(fading.every((x, at) => at === 0 || x <= fading[at - 1])).toBe(true);
  });

  it('fades a run that lands on a slow run where it lands in its frames', () => {
    const pages = createTakePages(1000, 0.5);
    pages.push(run(0, 1024, 0.5));
    pages.push(run(300, 512, 0.25));

    const earlier = pages.read(0, 0, 1024);

    expect(earlier[599]).toBeCloseTo(0, 4);
    expect(earlier[600 - fadeFrames - 1]).toBe(0.5);
  });

  it('keeps a run whole where the next one goes on from its end', () => {
    const pages = createTakePages(1000, 1);
    pages.push(run(0, 1024, 0.5));
    pages.push(run(1024, 512, 0.25));

    expect(pages.read(0, 0, 1024).every((x) => x === 0.5)).toBe(true);
  });

  it('sends the host the runs as they were sung', () => {
    const pages = createTakePages(1000, 1);
    pages.push(run(0, 50, 0.5));
    pages.push(run(20, 50, 0.25));

    const sent = pages.cut(true);

    expect(sent).toBeDefined();
    const packet = readRecordingPacket(sent ?? new ArrayBuffer(0));
    expect(Array.from(packet.samples).every((x) => x === 0.5)).toBe(true);
  });
});
