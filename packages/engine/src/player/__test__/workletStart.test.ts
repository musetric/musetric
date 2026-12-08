import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type PlayerPort } from '../protocol.cross.js';
import { limitWorkletStart, workletStartLimitMs } from '../workletStart.js';

const createOutput = (initiallyRunning: boolean) => {
  const listeners = new Set<() => void>();
  let running = initiallyRunning;
  return {
    output: {
      running: () => running,
      watchRunning: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    setRunning: (next: boolean) => {
      running = next;
      for (const listener of listeners) {
        listener();
      }
    },
    listeners,
  };
};

const open = (initiallyRunning = true) => {
  const posted: unknown[] = [];
  const port: PlayerPort = {
    postMessage: (message) => {
      posted.push(message);
    },
    // eslint-disable-next-line musetric/no-null-literal -- a port starts with no handler, as the DOM's MessagePort does
    onmessage: null,
    close: vi.fn(),
  };
  const output = createOutput(initiallyRunning);
  const limited = limitWorkletStart(port, output.output);
  const received: unknown[] = [];
  limited.onmessage = (event) => {
    received.push(event.data);
  };
  const answer = (type: string) => {
    port.onmessage?.(new MessageEvent('message', { data: { type } }));
  };
  const boot = () => {
    limited.postMessage({ type: 'boot', payload: {} });
  };
  return { port, posted, limited, received, answer, boot, ...output };
};

const failure = {
  type: 'failed',
  payload: {
    reason: `The worklet did not start in ${workletStartLimitMs} ms of running output`,
  },
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the start of the worklet', () => {
  it('fails a worklet that does not answer its boot in time', () => {
    const worklet = open();
    worklet.boot();
    vi.advanceTimersByTime(workletStartLimitMs - 1);
    expect(worklet.received).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(worklet.received).toEqual([failure]);
    expect(worklet.listeners.size).toBe(0);
  });

  it('lets a worklet that answers its boot run on', () => {
    const worklet = open();
    worklet.boot();
    vi.advanceTimersByTime(workletStartLimitMs - 1);
    worklet.answer('booted');
    vi.advanceTimersByTime(10 * workletStartLimitMs);
    expect(worklet.received).toEqual([{ type: 'booted' }]);
    expect(worklet.listeners.size).toBe(0);
  });

  it('counts no time while the output does not run', () => {
    const worklet = open(false);
    worklet.boot();
    vi.advanceTimersByTime(10 * workletStartLimitMs);
    expect(worklet.received).toEqual([]);
    worklet.setRunning(true);
    vi.advanceTimersByTime(workletStartLimitMs - 1);
    worklet.setRunning(false);
    vi.advanceTimersByTime(10 * workletStartLimitMs);
    expect(worklet.received).toEqual([]);
    worklet.setRunning(true);
    vi.advanceTimersByTime(workletStartLimitMs);
    expect(worklet.received).toEqual([failure]);
  });

  it('waits for no answer once the port is closed', () => {
    const worklet = open();
    worklet.boot();
    worklet.limited.close();
    vi.advanceTimersByTime(10 * workletStartLimitMs);
    expect(worklet.received).toEqual([]);
    expect(worklet.port.close).toHaveBeenCalledOnce();
    expect(worklet.listeners.size).toBe(0);
  });

  it('passes every message both ways', () => {
    const worklet = open();
    worklet.limited.postMessage({ type: 'play', payload: { command: 1 } });
    worklet.answer('setPlaying');
    vi.advanceTimersByTime(10 * workletStartLimitMs);
    expect(worklet.posted).toEqual([{ type: 'play', payload: { command: 1 } }]);
    expect(worklet.received).toEqual([{ type: 'setPlaying' }]);
  });
});
