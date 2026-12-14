/* eslint-disable musetric/no-classes */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAwakeOutput } from '../awakeOutput.js';

const noop = () => undefined;

// eslint-disable-next-line @typescript-eslint/consistent-type-assertions
const fake = <Type>(value: object): Type => value as Type;

const createFakeContext = (initialState: AudioContextState) => {
  const events = new EventTarget();
  let state = initialState;
  return {
    context: fake<AudioContext>({
      get state() {
        return state;
      },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      audioWorklet: { addModule: async () => Promise.resolve() },
    }),
    setState: (next: AudioContextState) => {
      state = next;
      events.dispatchEvent(new Event('statechange'));
    },
  };
};

const stubWorklet = () => {
  const postMessage = vi.fn();
  vi.stubGlobal(
    'AudioWorkletNode',
    class {
      readonly port = { postMessage };
      readonly disconnect = noop;
    },
  );
  return async (ms: number) => {
    postMessage.mockClear();
    await vi.advanceTimersByTimeAsync(ms);
    return postMessage.mock.calls.length;
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: noop,
  });
  vi.stubGlobal('window', { GestureEvent: noop });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the audio worklet of an output', () => {
  it('is kept awake in WebKit only while the output does not run', async () => {
    const countWakes = stubWorklet();
    const output = createFakeContext('suspended');
    createAwakeOutput(output.context);
    expect(await countWakes(2000)).toBe(5);

    output.setState('running');
    expect(await countWakes(2000)).toBe(0);

    output.setState('suspended');
    expect(await countWakes(2000)).toBe(5);

    output.setState('closed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is kept awake by the newest output alone', async () => {
    const countWakes = stubWorklet();
    const replaced = createFakeContext('suspended');
    const awakeOutput = createAwakeOutput(replaced.context);
    const next = createFakeContext('suspended');
    awakeOutput.attach(next.context);
    expect(await countWakes(2000)).toBe(5);

    next.setState('running');
    replaced.setState('closed');
    replaced.setState('suspended');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is left alone in other engines', async () => {
    const countWakes = stubWorklet();
    vi.stubGlobal('window', {});
    createAwakeOutput(createFakeContext('suspended').context);
    expect(vi.getTimerCount()).toBe(0);
    expect(await countWakes(2000)).toBe(0);
  });
});
