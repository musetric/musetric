import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOutputDelaySource } from '../outputDelay.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the source of the output delay', () => {
  it('is the timestamp on an engine without WebKit gesture events, as Chromium of Android and Windows', () => {
    vi.stubGlobal('window', {});
    expect(readOutputDelaySource()).toBe('timestamp');
  });

  it('is the output latency on WebKit', () => {
    vi.stubGlobal('window', { GestureEvent: () => undefined });
    expect(readOutputDelaySource()).toBe('latency');
  });
});
