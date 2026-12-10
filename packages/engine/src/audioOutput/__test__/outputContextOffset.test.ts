import { describe, expect, it } from 'vitest';
import { createOutputContextOffset } from '../outputContextOffset.js';

describe('offset of currentTime to the wall', () => {
  it('keeps every reading while currentTime renders, though it falls 40 ms', () => {
    const contextOffset = createOutputContextOffset();
    contextOffset.push(1, 0);
    contextOffset.push(1.08, 0.1);
    contextOffset.push(1.16, 0.2);
    expect(contextOffset.read()).toBeCloseTo(0.98, 6);
  });

  it('starts again from a reading 60 ms below the highest, since currentTime stood between them', () => {
    const contextOffset = createOutputContextOffset();
    contextOffset.push(1, 0);
    contextOffset.push(1.1, 0.1);
    contextOffset.push(1.14, 0.2);
    contextOffset.push(1.25, 0.3);
    expect(contextOffset.read()).toBeCloseTo(0.945, 6);
  });

  it('keeps only the last reading while currentTime stands 50 ms or more, and starts again once it renders', () => {
    const contextOffset = createOutputContextOffset();
    contextOffset.push(1.1, 0);
    contextOffset.push(1.1, 0.03);
    contextOffset.push(1.1, 0.06);
    contextOffset.push(1.1, 0.08);
    expect(contextOffset.read()).toBeCloseTo(1.02, 6);
    contextOffset.push(1.12, 0.09);
    contextOffset.push(1.22, 0.19);
    expect(contextOffset.read()).toBeCloseTo(1.03, 6);
  });
});
