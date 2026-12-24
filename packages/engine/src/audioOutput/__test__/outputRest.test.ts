import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOutputRest } from '../outputRest.js';

const restMs = 30000;
const suspendMs = 5;
const resumeMs = 40;
const readLeadMs = 1000;
const readMs = 42;

const readFor = (ms: number) => async () => {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const readNothing = readFor(0);

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

type FakeContextOptions = {
  refusing?: boolean;
  hanging?: boolean;
};

const createFakeContext = (options: FakeContextOptions = {}) => {
  const listeners: (() => void)[] = [];
  let state: AudioContextState = 'running';
  let suspends = 0;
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
      suspends += 1;
      await new Promise((resolve) => {
        setTimeout(resolve, suspendMs);
      });
      if (options.refusing) {
        throw new Error('The device refused');
      }
      setState('suspended');
    },
    resume: async () => {
      const suspendsBefore = suspends;
      await new Promise((resolve) => {
        if (!options.hanging) {
          setTimeout(() => {
            if (suspends === suspendsBefore) {
              resolve(undefined);
            }
          }, resumeMs);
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
    const rest = createOutputRest(() => context, readNothing);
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
    const rest = createOutputRest(() => context, readNothing);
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
    const rest = createOutputRest(() => context, readNothing);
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
    const rest = createOutputRest(() => context, readNothing);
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
    const rest = createOutputRest(() => context, readNothing);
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
    const rest = createOutputRest(() => context, readNothing);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    setState('interrupted');
    expect(rest.rests()).toBe(false);
  });

  it('does not rest an output that is not running', async () => {
    const { context, setState } = createFakeContext();
    const rest = createOutputRest(() => context, readNothing);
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
    const rest = createOutputRest(() => context, readNothing);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + suspendMs);
    expect(context.state).toBe('running');
    expect(rest.rests()).toBe(false);
    expect(error).toHaveBeenCalledOnce();
  });
  it('reads the output a second before it suspends it', async () => {
    const { context } = createFakeContext();
    const read = vi.fn(readNothing);
    const rest = createOutputRest(() => context, read);
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs - readLeadMs - 1);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(readLeadMs - 1);
    expect(rest.rests()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(rest.rests()).toBe(true);
    await vi.advanceTimersByTimeAsync(suspendMs);
    expect(context.state).toBe('suspended');
  });

  it('suspends the output only once a long reading ends', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context, readFor(readLeadMs + 500));
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs + 499);
    expect(rest.rests()).toBe(false);
    await vi.advanceTimersByTimeAsync(1 + suspendMs);
    expect(context.state).toBe('suspended');
  });

  it('does not suspend an output that a Play needs during the reading, and its resume does not wait for the reading', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context, readFor(readMs));
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs - readLeadMs + readMs / 2);
    rest.setNeeded(true);
    await expect(rest.resume()).resolves.toBe(false);

    await vi.advanceTimersByTimeAsync(restMs);
    expect(context.state).toBe('running');
    expect(rest.rests()).toBe(false);
  });

  it('does not suspend an output whose microphone opens during the reading', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context, readFor(readMs));
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs - readLeadMs + readMs / 2);
    rest.keepRunning();

    await vi.advanceTimersByTimeAsync(restMs * 2);
    expect(context.state).toBe('running');
  });

  it('rests 30 s after a Play and a Pause that both came during the reading', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context, readFor(readMs));
    rest.setNeeded(false);
    await vi.advanceTimersByTimeAsync(restMs - readLeadMs + readMs / 2);
    rest.setNeeded(true);
    rest.setNeeded(false);

    await vi.advanceTimersByTimeAsync(restMs - 1);
    expect(context.state).toBe('running');
    await vi.advanceTimersByTimeAsync(1 + suspendMs);
    expect(context.state).toBe('suspended');
  });

  it('brings an output back only once its suspend has ended', async () => {
    const { context } = createFakeContext();
    const rest = createOutputRest(() => context, readNothing);
    rest.leave();
    rest.comeBack();
    await vi.advanceTimersByTimeAsync(suspendMs);
    expect(context.state).toBe('suspended');
    await vi.advanceTimersByTimeAsync(resumeMs);
    expect(context.state).toBe('running');
  });

  it('ends a wake as the page is left and begins it anew after the return', async () => {
    const { context, setState } = createFakeContext();
    setState('suspended');
    const rest = createOutputRest(() => context, readNothing);
    const waking = rest.resume();
    await vi.advanceTimersByTimeAsync(resumeMs / 2);
    rest.leave();
    await vi.advanceTimersByTimeAsync(restMs);
    expect(context.state).toBe('suspended');
    rest.comeBack();
    await vi.advanceTimersByTimeAsync(resumeMs);
    expect(context.state).toBe('running');
    expect(await waking).toBe(true);
  });
});
