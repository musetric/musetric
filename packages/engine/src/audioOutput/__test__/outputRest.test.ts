import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutputRest } from '../outputRest.js';

const restMs = 30000;
const suspendMs = 5;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const createFakeContext = (failing = false) => {
  const listeners: (() => void)[] = [];
  let state: AudioContextState = 'running';
  const setState = (next: AudioContextState) => {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  };
  const context = fake<AudioContext>({
    get state() {
      return state;
    },
    addEventListener: (type: string, listener: () => void) => {
      if (type === 'statechange') {
        listeners.push(listener);
      }
    },
    suspend: async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, suspendMs);
      });
      if (failing) {
        throw new Error('The device refused');
      }
      setState('suspended');
    },
  });
  return { context, setState };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('output rest', () => {
  it('suspends the output 30 s after it is no longer needed, and not before', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs - 1);
    expect(context.state).toBe('running');
    expect(rest.rests()).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(rest.rests()).toBe(true);
    await vi.advanceTimersByTimeAsync(suspendMs);
    expect(context.state).toBe('suspended');
    expect(rest.rests()).toBe(true);
  });

  it('does not rest while the output is needed', async () => {
    const { context } = createFakeContext();
    createOutputRest(() => context);
    await vi.advanceTimersByTimeAsync(restMs * 3);
    expect(context.state).toBe('running');
  });

  it('counts the 30 s again when the output is needed for a while before them', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(20000);
    rest.setNeeded(true);
    await vi.advanceTimersByTimeAsync(5000);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs - 1);
    expect(context.state).toBe('running');
    await vi.advanceTimersByTimeAsync(1 + suspendMs);
    expect(context.state).toBe('suspended');
  });

  it('keeps the output running while a microphone is open, and rests 30 s after it closes', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context);
    const release = rest.keepRunning();
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs * 2);
    expect(context.state).toBe('running');

    release();
    release();
    await vi.advanceTimersByTimeAsync(restMs - 1);
    expect(context.state).toBe('running');
    await vi.advanceTimersByTimeAsync(1 + suspendMs);
    expect(context.state).toBe('suspended');
  });

  it('keeps the output running while one of two microphones stays open', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context);
    const first = rest.keepRunning();
    rest.keepRunning();
    rest.setNeeded(false);
    first();
    first();
    await vi.advanceTimersByTimeAsync(restMs * 2);
    expect(context.state).toBe('running');
  });

  it('lets a wake wait for the suspend in progress', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs);
    const waiting = rest.whenSuspended();
    await vi.advanceTimersByTimeAsync(suspendMs);
    await waiting;
    expect(context.state).toBe('suspended');
  });

  it('no longer rests once the output runs again', async () => {
    const { context, setState } = createFakeContext();
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    expect(rest.rests()).toBe(true);

    setState('running');
    expect(rest.rests()).toBe(false);
    setState('suspended');
    expect(rest.rests()).toBe(false);
  });

  it('does not count an output the system interrupts during its rest as resting', async () => {
    const { context, setState } = createFakeContext();
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    setState('interrupted');
    expect(rest.rests()).toBe(false);
  });

  it('does not rest an output that is not running', async () => {
    const { context, setState } = createFakeContext();
    const rest = createOutputRest(() => context);
    setState('suspended');
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    expect(rest.rests()).toBe(false);
  });

  it('does not rest when the output refuses to suspend', async () => {
    const error = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const { context } = createFakeContext(true);
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    expect(context.state).toBe('running');
    expect(rest.rests()).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });

  it('rests the output it is attached to', async () => {
    const old = createFakeContext();
    const next = createFakeContext();
    let { context } = old;
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    expect(old.context.state).toBe('suspended');

    context = next.context;
    rest.attach(next.context);
    expect(rest.rests()).toBe(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    expect(next.context.state).toBe('suspended');
    expect(rest.rests()).toBe(true);
  });
});
