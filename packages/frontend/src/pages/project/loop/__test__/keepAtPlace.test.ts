import { type EngineRange } from '@musetric/engine';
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
  discardTries: vi.fn(),
  insertTry: vi.fn(async () => Promise.resolve(true)),
}));
vi.mock('../../../../engine/engine.js', () => ({
  engine: {
    opened: { sampleRate: 1000 },
    store: { get: () => song.state },
    player: {
      openLoop: song.openLoop,
      closeLoop: song.closeLoop,
      discardTries: song.discardTries,
      insertTry: song.insertTry,
      replayRange: vi.fn(async () => Promise.resolve()),
    },
  },
}));
vi.mock('../loopView.js', () => ({ loopView: { comeHome: vi.fn() } }));

const range: EngineRange = { fromFrame: 1_000, toFrame: 4_000 };
const other: EngineRange = { fromFrame: 6_000, toFrame: 9_000 };
const walk = { visited: [], at: 0, here: true };
const sung = {
  range,
  loopTries: [{ id: 'first' }],
  loopSelectedTryId: 'first',
};

beforeEach(() => {
  vi.clearAllMocks();
  useProjectStore.getState().setLoopLeaving(undefined);
});

describe('the tries of a place, with the places on', () => {
  beforeEach(() => {
    song.state = { ...sung, placeWalk: walk };
  });

  it('leaves the loop open once a try is kept', async () => {
    await keepChosenTry(1);
    expect(song.insertTry).toHaveBeenCalledWith(1, 'first');
    expect(song.discardTries).toHaveBeenCalledOnce();
    expect(song.closeLoop).not.toHaveBeenCalled();
    expect(useProjectStore.getState().loopLeaving).toBeUndefined();
  });

  it('leaves the loop open once the original is kept', () => {
    dropTries();
    expect(song.discardTries).toHaveBeenCalledOnce();
    expect(song.closeLoop).not.toHaveBeenCalled();
  });

  it('leaves the loop open when a try kept again after a failure is in', async () => {
    song.insertTry.mockResolvedValueOnce(false);
    await keepChosenTry(1);
    expect(useProjectStore.getState().loopLeaving?.phase).toBe('failed');
    await keepChosenTry(1);
    expect(song.discardTries).toHaveBeenCalledOnce();
    expect(song.closeLoop).not.toHaveBeenCalled();
  });

  it('closes the loop when its cross was pressed', async () => {
    await leaveLoop();
    expect(useProjectStore.getState().loopLeaving?.phase).toBe('asked');
    await keepChosenTry(1);
    expect(song.closeLoop).toHaveBeenCalledOnce();
  });

  it('goes to the next place only after an answer', () => {
    goToLoop(other, walk);
    expect(song.openLoop).not.toHaveBeenCalled();
    dropTries();
    expect(song.openLoop).toHaveBeenCalledWith(other, walk);
  });
});

describe('the tries of a loop, with the places off', () => {
  beforeEach(() => {
    song.state = sung;
  });

  it('closes the loop once a try is kept', async () => {
    await keepChosenTry(1);
    expect(song.closeLoop).toHaveBeenCalledOnce();
  });

  it('closes the loop once the original is kept', () => {
    dropTries();
    expect(song.closeLoop).toHaveBeenCalledOnce();
  });
});
