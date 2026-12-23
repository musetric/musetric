import { afterEach, describe, expect, it, vi } from 'vitest';
import { followScreenRate } from '../screenRate.js';

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

type State = { transport: { playing: boolean }; frozen: boolean };

const setup = (playing: boolean) => {
  let state: State = { transport: { playing }, frozen: false };
  const listeners = new Set<() => void>();
  holder.engine = {
    store: {
      get: () => state,
      subscribe: (
        selector: (value: State) => unknown,
        listener: () => void,
      ) => {
        let last = selector(state);
        const follow = () => {
          const next = selector(state);
          if (next !== last) {
            last = next;
            listener();
          }
        };
        listeners.add(follow);
        return () => listeners.delete(follow);
      },
    },
  };
  const followPlayback = vi.fn<(following: boolean) => void>();
  const page = Object.assign(new EventTarget(), {
    MusetricScreen: { followPlayback },
  });
  vi.stubGlobal('window', page);
  return {
    told: () => followPlayback.mock.calls.flat(),
    page,
    change: (next: Partial<State>) => {
      state = { ...state, ...next };
      for (const listener of listeners) listener();
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the rate of the screen', () => {
  it('follows playback except while a gesture holds the picture', () => {
    const s = setup(false);
    const leave = followScreenRate();
    s.change({ transport: { playing: true } });
    s.change({ frozen: true });
    s.change({ frozen: false });
    s.change({ transport: { playing: false } });
    leave();
    expect(s.told()).toEqual([false, true, false, true, false, false]);
  });

  it('is given back when the page goes away during playback', () => {
    const s = setup(true);
    followScreenRate();
    s.page.dispatchEvent(new Event('pagehide'));
    expect(s.told()).toEqual([true, false]);
  });
});
