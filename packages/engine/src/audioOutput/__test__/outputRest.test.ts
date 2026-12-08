import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutputRest } from '../outputRest.js';

const restMs = 30000;
const suspendMs = 5;
const resumeMs = 40;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

type FakeContextOptions = {
  refusing?: boolean;
  hanging?: boolean;
};

const createFakeContext = (options: FakeContextOptions = {}) => {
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
      if (options.refusing) {
        throw new Error('The device refused');
      }
      setState('suspended');
    },
    resume: async () => {
      await new Promise((resolve) => {
        if (!options.hanging) {
          setTimeout(resolve, resumeMs);
        }
      });
      setState('running');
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

  it('resumes the output after the suspend in progress', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs);
    const resuming = rest.resume();
    await vi.advanceTimersByTimeAsync(suspendMs + resumeMs);
    await expect(resuming).resolves.toBe(true);
    expect(context.state).toBe('running');
    expect(rest.rests()).toBe(false);
  });

  it('rests again 30 s after the output runs again with nothing that needs it', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    const resuming = rest.resume();
    await vi.advanceTimersByTimeAsync(resumeMs);
    await resuming;
    await vi.advanceTimersByTimeAsync(restMs - 1);
    expect(context.state).toBe('running');
    await vi.advanceTimersByTimeAsync(1 + suspendMs);
    expect(context.state).toBe('suspended');
  });

  it('gives up a resume that does not end in 5 s', async () => {
    const { context } = createFakeContext({ hanging: true });
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    const resuming = rest.resume();
    const refused = expect(resuming).rejects.toThrow(
      'The output did not resume in 5000 ms',
    );
    await vi.advanceTimersByTimeAsync(5000);
    await refused;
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
    const { context } = createFakeContext({ refusing: true });
    const rest = createOutputRest(() => context);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    expect(context.state).toBe('running');
    expect(rest.rests()).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });
});
