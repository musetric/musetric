import { afterEach, describe, expect, it, vi } from 'vitest';
import { readOutputBreakMs } from '../outputBreakLimit.js';

const macAgent = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const iphoneAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X)';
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

  it('stays long in another browser of a Mac', () => {
    expect(read({}, macAgent, 0)).toBe(150);
  });
});
