import { type EngineRange, type EngineViewWindow } from '@musetric/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loopView } from '../loopView.js';

type State = {
  range?: EngineRange;
  viewWindow?: EngineViewWindow;
};

const song = vi.hoisted(() => {
  const state: State = {};
  return { state, position: 0 };
});
vi.mock('../../../../engine/engine.js', () => ({
  engine: {
    opened: { sampleRate: 1000 },
    position: { read: () => song.position },
    store: { get: () => song.state },
    view: {
      setViewWindow: (viewWindow: EngineViewWindow | undefined) => {
        song.state = { ...song.state, viewWindow };
      },
    },
  },
}));
vi.mock('../../settings/store.js', () => ({
  useSettingsStore: {
    getState: () => ({ visibleTime: 5, playheadRatio: 0.5 }),
  },
}));

const frameMilliseconds = 16;

const requestFrame = (draw: FrameRequestCallback) =>
  setTimeout(() => {
    draw(performance.now());
  }, frameMilliseconds);

const drawFrame = () => {
  vi.advanceTimersByTime(frameMilliseconds);
};

const getPlaces = () => {
  const { startFrame, frameCount } = loopView.getWindow();
  const range = loopView.getSeenRange();
  return range
    ? [range.fromFrame, range.toFrame].map(
        (frame) => (frame - startFrame) / frameCount,
      )
    : [];
};

const near = { fromFrame: 10_000, toFrame: 14_000 };
const far = { fromFrame: 41_000, toFrame: 47_500 };

describe('the view of a loop', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('requestAnimationFrame', requestFrame);
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    song.position = near.fromFrame;
    song.state = {
      range: near,
      viewWindow: { startFrame: 8_000, frameCount: 8_000 },
    };
  });
  afterEach(() => {
    loopView.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('glides to another range with both edges still on the screen', () => {
    loopView.glideTo(far);
    song.state = { ...song.state, range: far };
    song.position = far.fromFrame;

    const starts: number[] = [];
    for (let time = 0; time <= 560; time += frameMilliseconds) {
      const [from, to] = getPlaces();
      expect(from).toBeCloseTo(0.25, 3);
      expect(to).toBeCloseTo(0.75, 3);
      starts.push(loopView.getWindow().startFrame);
      drawFrame();
    }

    expect(starts).toEqual(starts.toSorted((a, b) => a - b));
    expect(new Set(starts).size).toBeGreaterThan(20);
    expect(loopView.getSeenRange()).toBe(far);
    expect(song.state.viewWindow).toEqual({
      startFrame: 37_750,
      frameCount: 13_000,
    });
  });

  it('keeps the cursor at the first edge while it glides', () => {
    loopView.glideTo(far);
    song.state = { ...song.state, range: far };
    drawFrame();
    const seen = loopView.getSeenRange()?.fromFrame ?? 0;
    expect(loopView.getCursorFrame(far.fromFrame)).toBe(seen);
    expect(loopView.getCursorFrame(far.fromFrame + 200)).toBe(seen + 200);
    expect(loopView.getCursorFrame(near.fromFrame)).toBe(seen);
  });

  it('stops where a hand takes the picture', () => {
    loopView.glideTo(far);
    song.state = { ...song.state, range: far };
    drawFrame();
    const taken = { startFrame: 30_000, frameCount: 20_000 };
    loopView.setWindow(taken);
    drawFrame();
    expect(song.state.viewWindow).toBe(taken);
    expect(loopView.getSeenRange()).toBe(far);
  });
});
