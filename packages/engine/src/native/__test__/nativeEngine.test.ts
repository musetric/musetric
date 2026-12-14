import { afterEach, describe, expect, it, vi } from 'vitest';
import { createNativeEngineParts } from '../nativeEngine.js';

const monitoringOn = (userAgent: string, maxTouchPoints: number) => {
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
  return createNativeEngineParts(48_000).monitoring;
};

describe('the voice of the native engine', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('is not played on a computer', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
    const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
    expect(monitoringOn(mac, 0)).toBe('notOnComputer');
    expect(monitoringOn(windows, 10)).toBe('notOnComputer');
  });

  it('is played on a phone', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)';
    const android = 'Mozilla/5.0 (Linux; Android 10; K)';
    expect(monitoringOn(iphone, 5)).toBeTypeOf('object');
    expect(monitoringOn(android, 5)).toBeTypeOf('object');
  });
});
