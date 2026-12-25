import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loopView } from '../loopView.js';
import {
  drawFrames,
  loopSong,
  settings,
  startFrames,
  stopFrames,
} from './loopSong.fixtures.js';

vi.mock('../../../../engine/engine.js', async () => {
  const { loopSong: song } = await import('./loopSong.fixtures.js');
  return { engine: song.engine };
});
vi.mock('../../settings/store.js', async () => {
  const { settings: own } = await import('./loopSong.fixtures.js');
  return { useSettingsStore: { getState: () => own } };
});

const near = { fromFrame: 10_000, toFrame: 14_000 };
const far = { fromFrame: 60_000, toFrame: 90_000 };
const scale = settings.visibleTime * 1000;
const beforeLine = settings.playheadRatio * scale;

const getOwnWindow = () => loopSong.engine.store.get().viewWindow;

describe('the picture of a loop', () => {
  let stopFollowing: (() => void) | undefined = undefined;

  beforeEach(() => {
    startFrames();
    loopSong.setState({ range: near, viewWindow: undefined });
    loopSong.moveTo(near.fromFrame);
    stopFollowing = loopView.follow();
  });
  afterEach(() => {
    drawFrames(1_000);
    stopFollowing?.();
    stopFrames();
  });

  it.each([2_000, 4_000, 8_000, 30_000])(
    'is the picture of the song at a loop of %i ms',
    (length) => {
      const range = { fromFrame: 10_000, toFrame: 10_000 + length };
      loopSong.setState({ range });
      loopSong.moveTo(11_000);

      expect(getOwnWindow()).toBeUndefined();
      expect(loopView.getWindow()).toEqual({
        startFrame: 11_000 - beforeLine,
        frameCount: scale,
      });
      expect(loopView.getCursorRatio()).toBe(settings.playheadRatio);
    },
  );

  it('glides to another loop with its scale and its line', () => {
    loopSong.setState({ range: far });
    loopSong.seek(far.fromFrame, 'player');

    const starts: number[] = [];
    while (getOwnWindow()) {
      const { startFrame, frameCount } = loopView.getWindow();
      expect(frameCount).toBe(scale);
      expect(loopView.getCursorRatio()).toBe(settings.playheadRatio);
      starts.push(startFrame);
      drawFrames(16);
    }

    expect(starts.length).toBeGreaterThan(20);
    expect(starts).toEqual(starts.toSorted((a, b) => a - b));
    expect(starts.at(-1)).toBe(far.fromFrame - beforeLine);
  });

  it('follows the playback while it glides', () => {
    loopSong.seek(near.toFrame, 'player');
    drawFrames(250);
    loopSong.moveTo(near.toFrame + 300);
    drawFrames(300);

    expect(getOwnWindow()).toBeUndefined();
    expect(loopView.getWindow().startFrame).toBe(
      near.toFrame + 300 - beforeLine,
    );
  });

  it('cuts at the turn, where the playback goes back by itself', () => {
    loopSong.moveTo(near.toFrame);
    loopSong.moveTo(near.fromFrame);
    expect(getOwnWindow()).toBeUndefined();
  });

  it('leaves a drag of the picture to the hand', () => {
    loopSong.seek(near.fromFrame + 900, 'spectrogramVisualization');
    expect(getOwnWindow()).toBeUndefined();
  });

  it('goes to an edge held on the bar and comes back without a jump', () => {
    loopView.lookAt('to', near.toFrame);
    expect(getOwnWindow()?.startFrame).toBe(near.fromFrame - beforeLine);
    drawFrames(300);
    const seen = loopView.getWindow();
    const edgeRatio = (near.toFrame - seen.startFrame) / scale;
    expect(seen.frameCount).toBe(scale);
    expect(edgeRatio).toBeGreaterThan(settings.playheadRatio);
    expect(edgeRatio).toBeLessThan(1);

    loopSong.seek(near.toFrame - 1_000, 'player');
    loopView.comeHome();
    expect(loopView.getWindow().startFrame).toBeCloseTo(seen.startFrame, -1);
    drawFrames(600);
    expect(getOwnWindow()).toBeUndefined();
  });

  it('keeps the held edge in sight however fast it goes', () => {
    loopSong.setState({ range: far });
    loopView.lookAt('to', near.toFrame);
    drawFrames(300);
    for (let frame = near.toFrame; frame < 60_000; frame += 1_500) {
      loopView.lookAt('to', frame);
      const { startFrame } = loopView.getWindow();
      expect(startFrame).toBeLessThan(frame);
      expect(startFrame + scale).toBeGreaterThan(frame);
      drawFrames(16);
    }
  });

  it('stands under a hand that holds an edge on it', () => {
    loopView.hold();
    const held = loopView.getWindow();
    loopSong.moveTo(near.fromFrame + 500);
    expect(loopView.getWindow()).toEqual(held);
    expect(loopView.getCursorRatio()).toBeCloseTo(
      settings.playheadRatio + 500 / scale,
    );
  });

  it('eases from the window of a place into its own', () => {
    loopView.show({ startFrame: 20_000, frameCount: 12_000 });
    drawFrames(400);
    expect(loopView.getPlaceWindow()).toEqual({
      startFrame: 20_000,
      frameCount: 12_000,
    });

    loopView.comeHome();
    const counts: number[] = [];
    while (getOwnWindow()) {
      counts.push(loopView.getWindow().frameCount);
      drawFrames(16);
    }
    expect(counts[0]).toBe(12_000);
    expect(counts).toEqual(counts.toSorted((a, b) => b - a));
    expect(counts.at(-1)).toBe(scale);
    expect(loopView.getPlaceWindow()).toBeUndefined();
  });
});
