import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOutputBreakMs } from '../outputBreakLimit.js';

const macAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const iphoneAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)';
const chrome = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0';
const windowsAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const androidAgent = 'Mozilla/5.0 (Linux; Android 10; K)';
const webKit = { GestureEvent: () => undefined };

describe('the limit of a break of the output', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const read = (page: object, userAgent: string, maxTouchPoints: number) => {
    vi.stubGlobal('window', page);
    vi.stubGlobal('navigator', { userAgent, maxTouchPoints });
    return readOutputBreakMs();
  };

  it('is shorter in the WebKit of a Mac', () => {
    expect(read(webKit, macAgent, 0)).toBe(40);
  });

  it('stays long in the WebKit of an iPhone and of an iPad, which calls itself a Mac', () => {
    expect(read(webKit, iphoneAgent, 5)).toBe(150);
    expect(read(webKit, macAgent, 5)).toBe(150);
  });

  it('is shorter in Chrome on Windows, with a touch screen too', () => {
    expect(read({}, `${windowsAgent} ${chrome}`, 0)).toBe(100);
    expect(read({}, `${windowsAgent} ${chrome}`, 10)).toBe(100);
  });

  it('is shorter in Chrome on a Mac', () => {
    expect(read({}, `${macAgent} ${chrome}`, 0)).toBe(55);
  });

  it('stays long in another browser of Windows, and in Chrome on a phone', () => {
    expect(read({}, `${windowsAgent} Gecko/20100101 Firefox/140.0`, 0)).toBe(
      150,
    );
    expect(read({}, `${androidAgent} ${chrome}`, 5)).toBe(150);
  });
});
