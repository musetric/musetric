import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutputSwitch } from '../outputSwitch.js';

const openMs = 300;

const createContext = () => {
  const listeners = new Set<() => void>();
  const context = {
    state: 'running',
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
  };
  const turn = (state: AudioContextState) => {
    context.state = state;
    for (const listener of listeners) {
      listener();
    }
  };
  const pass = async (ms: number) =>
    new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  return {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    context: context as unknown as AudioContext,
    turn,
    listeners,
    change: async () => {
      turn('suspended');
      await pass(openMs);
      setTimeout(() => {
        turn('running');
      }, 1);
    },
    refuse: async () => {
      turn('suspended');
      await pass(openMs);
      throw new Error('The output is not found');
    },
  };
};

describe('a switch of the output by the page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lasts until the sound runs again, after the browser took the output', async () => {
    const { context, change, listeners } = createContext();
    const states: string[] = [];
    const outputSwitch = createOutputSwitch();
    outputSwitch.onSettled(() => {
      states.push(context.state);
    });
    expect(outputSwitch.switches()).toBe(false);
    const switched = outputSwitch.run(context, change);
    expect(outputSwitch.switches()).toBe(true);
    await vi.advanceTimersByTimeAsync(openMs);
    await switched;
    expect(context.state).toBe('suspended');
    expect(outputSwitch.switches()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(outputSwitch.switches()).toBe(false);
    expect(states).toEqual(['running']);
    expect(listeners.size).toBe(0);
  });

  it('ends at a refusal, which the browser leaves silent', async () => {
    const { context, refuse } = createContext();
    const states: string[] = [];
    const outputSwitch = createOutputSwitch();
    outputSwitch.onSettled(() => {
      states.push(context.state);
    });
    const switched = expect(outputSwitch.run(context, refuse)).rejects.toThrow(
      'The output is not found',
    );
    await vi.advanceTimersByTimeAsync(openMs);
    await switched;
    expect(outputSwitch.switches()).toBe(false);
    expect(states).toEqual(['suspended']);
  });

  it('ends at once when the sound did not run before it', async () => {
    const { context, turn } = createContext();
    turn('suspended');
    const outputSwitch = createOutputSwitch();
    await outputSwitch.run(context, async () => Promise.resolve());
    expect(outputSwitch.switches()).toBe(false);
  });

  it('ends after a limit when the sound never runs again', async () => {
    const { context, turn } = createContext();
    const outputSwitch = createOutputSwitch();
    await outputSwitch.run(context, async () => {
      turn('suspended');
      return Promise.resolve();
    });
    await vi.advanceTimersByTimeAsync(4000);
    expect(outputSwitch.switches()).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(outputSwitch.switches()).toBe(false);
  });

  it('lasts over a second switch that began inside the first', async () => {
    const { context, turn, change } = createContext();
    const outputSwitch = createOutputSwitch();
    const first = outputSwitch.run(context, change);
    const second = outputSwitch.run(context, async () => {
      await first;
      await change();
    });
    await vi.advanceTimersByTimeAsync(openMs);
    expect(outputSwitch.switches()).toBe(true);
    await vi.advanceTimersByTimeAsync(openMs - 10);
    expect(outputSwitch.switches()).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    await second;
    turn('running');
    await vi.advanceTimersByTimeAsync(0);
    expect(outputSwitch.switches()).toBe(false);
  });
});
