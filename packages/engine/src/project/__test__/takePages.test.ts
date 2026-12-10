import { describe, expect, it } from 'vitest';
import { createTakePages } from '../takePages.worker.js';

const rate = 1000;

const chunk = (startFrame: number, offset: number, frameCount: number) => ({
  startFrame,
  offset,
  samples: new Float32Array(frameCount).fill(0.5),
});

const shifts = (pages: ReturnType<typeof createTakePages>) =>
  pages.runs().map((run) => [run.startFrame, run.shift]);

describe('take pages', () => {
  it('lays a moved run and the runs that go on from it at the shift', () => {
    const pages = createTakePages(rate, 1);
    pages.push(chunk(0, 0, 100));
    pages.push(chunk(500, 0, 100));
    pages.push(chunk(600, 0, 100));
    pages.push(chunk(900, 0, 100));

    expect(pages.move(1, 500, -7)).toBe(true);
    expect(shifts(pages)).toEqual([
      [0, 0],
      [500, -7],
      [600, -7],
      [900, 0],
    ]);
  });

  it('moves the run the host names where two runs begin at one frame', () => {
    const pages = createTakePages(rate, 1);
    pages.push(chunk(500, 0, 100));
    pages.push(chunk(500, 0, 100));
    pages.move(0, 500, 3);

    expect(pages.move(1, 500, -6)).toBe(true);
    expect(shifts(pages)).toEqual([
      [500, 3],
      [500, -6],
    ]);
  });

  it('carries the shift into a run that goes on from a moved run', () => {
    const pages = createTakePages(rate, 1);
    pages.push(chunk(500, 0, 100));
    pages.move(0, 500, 4);
    pages.push(chunk(600, 0, 100));
    pages.push(chunk(800, 0, 100));

    expect(shifts(pages)).toEqual([
      [500, 4],
      [600, 4],
      [800, 0],
    ]);
  });

  it('takes the shifts the host holds when the take resumes, into the runs it has not sent', () => {
    const pages = createTakePages(rate, 1);
    pages.push(chunk(0, 0, 100));
    pages.push(chunk(500, 0, 100));
    pages.push(chunk(600, 0, 100));
    pages.push(chunk(900, 0, 100));

    pages.hold([
      { startFrame: 0, frameCount: 100, shift: 0 },
      { startFrame: 500, frameCount: 60, shift: -9 },
    ]);

    expect(shifts(pages)).toEqual([
      [0, 0],
      [500, -9],
      [600, -9],
      [900, 0],
    ]);
  });

  it('leaves the runs as they lie for a run it does not hold', () => {
    const pages = createTakePages(rate, 1);
    pages.push(chunk(0, 0, 100));

    expect(pages.move(1, 300, 5)).toBe(false);
    expect(pages.move(0, 300, 5)).toBe(false);
    expect(shifts(pages)).toEqual([[0, 0]]);
  });
});
