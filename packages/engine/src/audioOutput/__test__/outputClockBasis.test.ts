import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOutputClockBasis } from '../outputClockBasis.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the basis of the output clock', () => {
  it('is the timestamp on an engine without WebKit gesture events, as Chromium of Android and Windows', () => {
    vi.stubGlobal('window', {});
    expect(readOutputClockBasis()).toBe('timestamp');
  });

  it('is the render quantum on WebKit', () => {
    vi.stubGlobal('window', { GestureEvent: () => undefined });
    expect(readOutputClockBasis()).toBe('quantum');
  });
});
