import { type EngineRange, type PlaceWalk } from '@musetric/engine';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../store.js';
import {
  dropTries,
  goToLoop,
  keepChosenTry,
  leaveLoop,
} from '../loopActions.js';

const song = vi.hoisted(() => ({
  state: {},
  openLoop: vi.fn(),
  closeLoop: vi.fn(),
  insertTry: vi.fn(async () => Promise.resolve(true)),
}));
vi.mock('../../../../engine/engine.js', () => ({
  engine: {
    opened: { sampleRate: 1000 },
    store: { get: () => song.state },
    player: {
      openLoop: song.openLoop,
      closeLoop: song.closeLoop,
      insertTry: song.insertTry,
      replayRange: vi.fn(async () => Promise.resolve()),
    },
  },
}));
vi.mock('../loopView.js', () => ({ loopView: { comeHome: vi.fn() } }));

const range: EngineRange = { fromFrame: 1_000, toFrame: 4_000 };
const other: EngineRange = { fromFrame: 6_000, toFrame: 9_000 };
const walk: PlaceWalk = {
  place: {
    phraseIndex: 0,
    start: 6,
    end: 9,
    piece: { start: 6, end: 9 },
    lowCents: 5000,
    highCents: 5200,
    cents: 200,
    lateSeconds: 0,
    kind: 'pitch',
    weight: 1,
  },
  here: true,
  pulled: [],
};
const sung = {
  range,
  loopTries: [{ id: 'first' }],
  loopSelectedTryId: 'first',
};

beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.getState().setLoopLeaving(undefined);
});

describe.each([
  ['on', { ...sung, placeWalk: walk }],
  ['off', sung],
])('an answer about the tries, with the places %s', (_, state) => {
  beforeEach(() => {
    song.state = state;
  });

  it('closes the loop once a try is applied', async () => {
    await keepChosenTry(1);
    expect(song.insertTry).toHaveBeenCalledWith(1, 'first');
    expect(song.closeLoop).toHaveBeenCalledOnce();
    expect(useProjectStore.getState().loopLeaving).toBeUndefined();
  });

  it('closes the loop once the original is applied', () => {
    dropTries();
    expect(song.closeLoop).toHaveBeenCalledOnce();
  });

  it('closes the loop only once a try that failed is in', async () => {
    song.insertTry.mockResolvedValueOnce(false);
    await keepChosenTry(1);
    expect(useProjectStore.getState().loopLeaving?.phase).toBe('failed');
    expect(song.closeLoop).not.toHaveBeenCalled();
    await keepChosenTry(1);
    expect(song.closeLoop).toHaveBeenCalledOnce();
  });

  it('closes the loop when its cross was pressed', async () => {
    await leaveLoop();
    expect(useProjectStore.getState().loopLeaving?.phase).toBe('asked');
    await keepChosenTry(1);
    expect(song.closeLoop).toHaveBeenCalledOnce();
  });

  it('goes to another loop only after an answer', () => {
    goToLoop(other, walk);
    expect(song.openLoop).not.toHaveBeenCalled();
    dropTries();
    expect(song.openLoop).toHaveBeenCalledWith(other, walk);
    expect(song.closeLoop).not.toHaveBeenCalled();
  });
});
