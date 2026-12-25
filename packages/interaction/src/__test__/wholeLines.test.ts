import { describe, expect, it } from 'vitest';
import { getRiseToWhole, getWholeClip, type LineEdges } from '../wholeLines.js';

const nothing = 'inset(100%)';
const view = { top: 100, bottom: 180 };
const low = { top: 100, bottom: 125 };

const createLine = (top: number, rowCount: number): LineEdges => ({
  box: { top, bottom: top + 8 + rowCount * 21 },
  rows: Array.from({ length: rowCount }, (_, index) => ({
    top: top + 4 + index * 21,
    bottom: top + 4 + (index + 1) * 21,
  })),
});

describe('getWholeClip', () => {
  it('shows a line that stands whole in the view', () => {
    expect(getWholeClip(createLine(100, 2), view)).toBe('');
    expect(getWholeClip(createLine(150, 1), view)).toBe('');
  });

  it('counts the letters of a line and not the air around them', () => {
    expect(getWholeClip(createLine(97, 1), view)).toBe('');
    expect(getWholeClip(createLine(155, 1), view)).toBe('');
  });

  it('hides a line that an edge of the view cuts', () => {
    expect(getWholeClip(createLine(90, 2), view)).toBe(nothing);
    expect(getWholeClip(createLine(150, 2), view)).toBe(nothing);
  });

  it('shows only the whole rows of a line longer than the view', () => {
    expect(getWholeClip(createLine(100, 4), view)).toBe('inset(4px 0 25px)');
    expect(getWholeClip(createLine(79, 2), low)).toBe('inset(25px 0 4px)');
    expect(getWholeClip(createLine(90, 2), low)).toBe(nothing);
  });
});

describe('getRiseToWhole', () => {
  it('goes to the nearest line', () => {
    const lines = [createLine(90, 1), createLine(119, 2)];
    expect(getRiseToWhole(lines, view)).toBe(-10);
    expect(getRiseToWhole(lines.slice(1), view)).toBe(19);
  });

  it('goes to the nearest row of a line longer than the view', () => {
    expect(getRiseToWhole([createLine(82, 2)], low)).toBe(3);
  });
});
