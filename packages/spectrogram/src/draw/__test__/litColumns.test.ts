import { describe, expect, it } from 'vitest';
import { getLitColumns } from '../litColumns.js';

const grid = { columnStep: 100, windowCount: 400 };
const position = { baseColumn: 50, columnPhase: 0.25 };

describe('the lit part of the picture', () => {
  it('begins and ends with the span, to a part of a column', () => {
    const litSpan = { fromFrame: 6_000, toFrame: 20_050 };
    expect(getLitColumns({ ...grid, litSpan }, position)).toEqual([
      9.75, 150.25,
    ]);
  });

  it('is the whole picture without a span', () => {
    const litSpan = { fromFrame: -Infinity, toFrame: Infinity };
    expect(getLitColumns({ ...grid, litSpan }, position)).toEqual([-1, 401]);
  });

  it('is empty beside a span out of sight', () => {
    const litSpan = { fromFrame: 90_000, toFrame: 95_000 };
    expect(getLitColumns({ ...grid, litSpan }, position)).toEqual([401, 401]);
  });
});
