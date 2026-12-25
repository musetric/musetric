import { afterEach, describe, expect, it, vi } from 'vitest';
import { askBeforeUnload } from '../askBeforeUnload.js';

const holder = vi.hoisted(() => ({ engine: {} }));
vi.mock('../../engine/engine.js', () => ({
  get engine() {
    return holder.engine;
  },
}));

type State = {
  takeUndelivered?: boolean;
  loopTries: object[];
  loopTryPhase?: 'armed' | 'writing';
  songAside?: { loopTries: object[] };
};

const setup = (first: State) => {
  let state = first;
  let follow: () => void = () => undefined;
  holder.engine = {
    store: {
      get: () => state,
      subscribe: (
        selector: (value: State) => boolean,
        listener: () => void,
      ) => {
        let last = selector(state);
        follow = () => {
          const next = selector(state);
          if (next !== last) {
            last = next;
            listener();
          }
        };
        return () => undefined;
      },
    },
  };
  const page = new EventTarget();
  vi.stubGlobal('window', page);
  askBeforeUnload();
  return {
    change: (next: State) => {
      state = next;
      follow();
    },
    asks: () =>
      !page.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('a reload or a closed tab', () => {
  it('asks from the first note of a try until the tries are answered', () => {
    const page = setup({ loopTries: [] });
    expect(page.asks()).toBe(false);
    page.change({ loopTries: [], loopTryPhase: 'armed' });
    expect(page.asks()).toBe(false);
    page.change({ loopTries: [], loopTryPhase: 'writing' });
    expect(page.asks()).toBe(true);
    page.change({ loopTries: [{}] });
    expect(page.asks()).toBe(true);
    page.change({ loopTries: [{}], loopTryPhase: 'armed' });
    expect(page.asks()).toBe(true);
    page.change({ loopTries: [] });
    expect(page.asks()).toBe(false);
  });

  it('asks about the tries under the calibration, not about its piece', () => {
    const page = setup({ loopTries: [{}], songAside: { loopTries: [] } });
    expect(page.asks()).toBe(false);
    page.change({
      loopTries: [],
      loopTryPhase: 'writing',
      songAside: { loopTries: [] },
    });
    expect(page.asks()).toBe(false);
    page.change({ loopTries: [], songAside: { loopTries: [{}] } });
    expect(page.asks()).toBe(true);
  });

  it('asks until the host has the take, in the song and after it is left', () => {
    const page = setup({ loopTries: [], takeUndelivered: true });
    expect(page.asks()).toBe(true);
    page.change({ loopTries: [], takeUndelivered: false });
    expect(page.asks()).toBe(false);
  });
});
