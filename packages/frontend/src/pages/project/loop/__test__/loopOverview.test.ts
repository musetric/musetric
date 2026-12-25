import { type api } from '@musetric/api';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { playHaptic } from '../../haptics.js';
import { createLoopOverview, type LoopOverview } from '../loopOverview.js';
import {
  drawFrames,
  loopSong,
  startFrames,
  stopFrames,
} from './loopSong.fixtures.js';

vi.mock('../../../../engine/engine.js', async () => {
  const { loopSong: song } = await import('./loopSong.fixtures.js');
  return { engine: song.engine };
});
vi.mock('../../settings/store.js', async () => {
  const { settings } = await import('./loopSong.fixtures.js');
  return { useSettingsStore: { getState: () => settings } };
});
vi.mock('../../haptics.js', () => ({ playHaptic: vi.fn() }));
vi.mock('@musetric/utils/dom', () => ({
  subscribeResizeObserver: () => () => undefined,
}));

const side = 40;
const width = 400;
const range = { fromFrame: 10_000, toFrame: 14_000 };

const line = (start: number): api.subtitle.Segment => ({
  start,
  end: start + 4,
  text: 'one two three',
  words: [
    { text: 'one', start, end: start + 1 },
    { text: 'two', start: start + 2, end: start + 2.5 },
    { text: 'three', start: start + 3.5, end: start + 4 },
  ],
});
const subtitle = [line(10), line(15), line(20)];

const createArea = () => {
  const area: Pick<HTMLElement, 'clientWidth'> = { clientWidth: width };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return area as HTMLElement;
};

const getPlaces = (overview: LoopOverview) => {
  const view = overview.getView();
  const piece = overview.getPiece();
  return [piece?.from ?? NaN, piece?.to ?? NaN].map(
    (frame) => ((frame - view.from) / (view.to - view.from)) * width,
  );
};

describe('the whole loop on the bar', () => {
  let overview = createLoopOverview({ area: createArea(), side });

  beforeEach(() => {
    vi.mocked(playHaptic).mockClear();
    startFrames();
    loopSong.setState({ range });
    overview = createLoopOverview({ area: createArea(), side });
  });
  afterEach(() => {
    drawFrames(1_000);
    overview.dispose();
    stopFrames();
  });

  it.each([2_000, 4_000, 8_000, 30_000, 80_000])(
    'has both edges at its sides at a loop of %i ms',
    (length) => {
      loopSong.setState({
        range: { fromFrame: 5_000, toFrame: 5_000 + length },
      });
      drawFrames(500);
      const [from, to] = getPlaces(overview);
      expect(from).toBeCloseTo(side);
      expect(to).toBeCloseTo(width - side);
    },
  );

  it('keeps its scale while its own edge is held, and settles after', () => {
    overview.holdEdge();
    const view = overview.getView();
    overview.moveEdge('to', 13_000);
    expect(overview.getView()).toEqual(view);
    expect(overview.getPiece()).toEqual({ from: 10_000, to: 13_000 });

    overview.dropEdge('to');
    drawFrames(500);
    expect(getPlaces(overview)[1]).toBeCloseTo(width - side);
  });

  it('widens past its side under a held edge', () => {
    overview.holdEdge();
    const { from, to } = overview.getView();
    overview.pushView('to', 0.1, 1);
    expect(overview.getView().from).toBe(from);
    expect(overview.getView().to).toBeCloseTo(to + 0.1 * (to - from));
  });

  it('stops a held edge at the end of a line, then of a word', () => {
    overview.setSubtitle(subtitle);
    overview.holdEdge();
    overview.moveEdge('to', 14_600);
    overview.moveEdge('to', 14_550);
    expect(overview.getPiece()?.to).toBe(14_500);
    overview.moveEdge('to', 13_100);
    expect(overview.getPiece()?.to).toBe(13_000);
    overview.moveEdge('to', 13_400);
    expect(overview.getPiece()?.to).toBe(13_400);
    expect(vi.mocked(playHaptic).mock.calls).toEqual([['detent'], ['tick']]);
  });

  const holdAtSide = (milliseconds: number, strength: number) => {
    for (let passed = 0; passed < milliseconds; passed += 16) {
      overview.moveEdge('to', overview.getView().to);
      overview.pushView('to', 0.01, strength);
      drawFrames(16);
    }
    return overview.getPiece()?.to;
  };

  it('takes a line at a time under an edge held at its side, and rests', () => {
    overview.setSubtitle(subtitle);
    overview.holdEdge();
    expect(holdAtSide(320, 1)).toBe(19_500);
    expect(holdAtSide(480, 1)).toBe(19_500);
    expect(holdAtSide(480, 1)).toBe(24_500);
    expect(overview.getView().from).toBeLessThan(10_000);
  });

  it('rests less the further beyond its side the edge is held', () => {
    overview.setSubtitle(subtitle);
    overview.holdEdge();
    expect(holdAtSide(320, 2)).toBe(19_500);
    expect(holdAtSide(480, 2)).toBe(24_500);
  });

  it('lands on a line when it is let go between two', () => {
    overview.setSubtitle(subtitle);
    overview.holdEdge();
    const between = holdAtSide(96, 1);
    expect(between).toBeGreaterThan(14_000);
    expect(between).toBeLessThan(19_500);
    overview.dropEdge('to');
    drawFrames(500);
    expect(overview.getPiece()?.to).toBe(19_500);
  });

  it('names the edge that is held until it is let go', () => {
    overview.holdEdge();
    expect(overview.getHeldEdge()).toBeUndefined();
    overview.moveEdge('to', 13_000);
    expect(overview.getHeldEdge()).toBe('to');
    overview.dropEdge('to');
    expect(overview.getHeldEdge()).toBeUndefined();
  });

  it('shows on the picture the edge that is held on it', () => {
    overview.holdEdge();
    overview.moveEdge('to', 13_000);
    drawFrames(300);
    const seen = loopSong.engine.store.get().viewWindow;
    expect(seen?.frameCount).toBe(5_000);
    expect(seen?.startFrame).toBeLessThan(13_000);
    expect((seen?.startFrame ?? 0) + 5_000).toBeGreaterThan(13_000);
  });
});
