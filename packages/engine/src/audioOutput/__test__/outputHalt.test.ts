import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutputHalt } from '../outputHalt.js';

const createContext = (state: AudioContextState) => {
  const listeners: (() => void)[] = [];
  const context = {
    state,
    addEventListener: (_type: string, listener: () => void) => {
      listeners.push(listener);
    },
  };
  const tell = () => {
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
    context: context as unknown as AudioContext,
    turnUntold: (next: AudioContextState) => {
      context.state = next;
    },
    turn: (next: AudioContextState) => {
      context.state = next;
      tell();
    },
  };
};

describe('a halt of the output by its context', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const pass = (ms: number) => {
    vi.setSystemTime(Date.now() + ms);
  };

  it('holds for a wait the context stood in, also when it runs again', () => {
    const { context, turn } = createContext('running');
    const halt = createOutputHalt(context);
    const brokeAtMs = Date.now();
    turn('suspended');
    pass(2000);
    expect(halt.haltedSince(brokeAtMs)).toBe(true);
    turn('running');
    expect(halt.haltedSince(brokeAtMs)).toBe(true);
  });

  it('holds between the turn of the state and the event that tells of it', () => {
    const { context, turn, turnUntold } = createContext('running');
    const halt = createOutputHalt(context);
    const brokeAtMs = Date.now();
    turn('suspended');
    pass(2000);
    turnUntold('running');
    expect(halt.haltedSince(brokeAtMs)).toBe(true);
    turn('running');
    expect(halt.haltedSince(brokeAtMs)).toBe(true);
    expect(halt.haltedSince(Date.now())).toBe(false);
  });

  it('does not hold for a wait that began after the context ran again', () => {
    const { context, turn } = createContext('suspended');
    const halt = createOutputHalt(context);
    turn('running');
    pass(300);
    const brokeAtMs = Date.now();
    pass(200);
    expect(halt.haltedSince(brokeAtMs)).toBe(false);
  });

  it('follows the context that took the place of another', () => {
    const before = createContext('running');
    const after = createContext('running');
    const halt = createOutputHalt(before.context);
    halt.attach(after.context);
    before.turn('closed');
    expect(halt.haltedSince(Date.now())).toBe(false);
    after.turn('suspended');
    expect(halt.haltedSince(Date.now())).toBe(true);
  });
});
