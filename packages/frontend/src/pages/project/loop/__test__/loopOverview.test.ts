import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
vi.mock('@musetric/utils/dom', () => ({
  subscribeResizeObserver: () => () => undefined,
}));

const side = 40;
const width = 400;
const range = { fromFrame: 10_000, toFrame: 14_000 };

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
    overview.pushView('to', 0.1);
    expect(overview.getView().from).toBe(from);
    expect(overview.getView().to).toBeCloseTo(to + 0.1 * (to - from));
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
