import { describe, expect, it } from 'vitest';
import { type Heard } from '../outputClockBasis.js';
import { createOutputContextOffset } from '../outputContextOffset.js';

const heardAt = (performanceMs: number, reported = true): Heard => ({
  contextTime: 1,
  performanceMs,
  reported,
  standing: false,
});

describe('offset of currentTime to the wall', () => {
  it('drops what it read before the timestamp of the output first moves after a start', () => {
    const contextOffset = createOutputContextOffset();
    contextOffset.restart();
    contextOffset.push(heardAt(100), 0.056);
    contextOffset.push(heardAt(100), 0.03);
    expect(contextOffset.read()).toBeCloseTo(0.043, 6);
    contextOffset.push(heardAt(180), 0);
    contextOffset.push(heardAt(260), 0.002);
    expect(contextOffset.read()).toBeCloseTo(0.001, 6);
  });

  it('keeps what it read when the output tells no timestamp', () => {
    const contextOffset = createOutputContextOffset();
    contextOffset.restart();
    contextOffset.push(heardAt(100, false), 0.01);
    contextOffset.push(heardAt(200, false), 0.02);
    contextOffset.push(heardAt(300, false), 0.03);
    expect(contextOffset.read()).toBeCloseTo(0.02, 6);
  });

  it('waits for the timestamp to move again after the next start', () => {
    const contextOffset = createOutputContextOffset();
    contextOffset.restart();
    contextOffset.push(heardAt(100), 0.01);
    contextOffset.push(heardAt(200), 0.01);
    contextOffset.restart();
    contextOffset.push(heardAt(300), 0.05);
    contextOffset.push(heardAt(300), 0.03);
    contextOffset.push(heardAt(400), 0.02);
    expect(contextOffset.read()).toBeCloseTo(0.02, 6);
  });
});
