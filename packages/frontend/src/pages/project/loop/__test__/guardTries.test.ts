import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../store.js';
import { guardTries } from '../guardTries.js';

const mocks = vi.hoisted(() => ({
  loopTries: new Array<{ id: string }>(),
  songAside: false,
  guardLeaving:
    vi.fn<(guard: (go: () => void) => (() => void) | undefined) => void>(),
  leaveLoop: vi.fn(async () => Promise.resolve()),
}));

vi.mock('@musetric/spa-router', () => ({ guardLeaving: mocks.guardLeaving }));
vi.mock('../loopActions.js', () => ({ leaveLoop: mocks.leaveLoop }));
vi.mock('../../../../engine/engine.js', () => ({
  engine: {
    store: {
      get: () => ({
        loopTries: mocks.loopTries,
        songAside: mocks.songAside ? {} : undefined,
      }),
    },
  },
}));

const leave = () => {
  const go = vi.fn();
  guardTries();
  return { go, stay: mocks.guardLeaving.mock.lastCall?.[0](go) };
};

describe('leaving a song', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loopTries = [];
    mocks.songAside = false;
    useProjectStore.getState().setLoopLeaving(undefined);
    useProjectStore.getState().setVoiceCalibrationPrompt(undefined);
  });

  it('goes on where no try waits', () => {
    expect(leave().stay).toBeUndefined();
  });

  it('asks what stays of the tries', () => {
    mocks.loopTries = [{ id: 'sung' }];
    const { go, stay } = leave();
    stay?.();
    expect(mocks.leaveLoop).toHaveBeenCalledWith({ kind: 'away', go });
  });

  it('takes the question away that is open', () => {
    mocks.loopTries = [{ id: 'sung' }];
    useProjectStore.getState().setLoopLeaving({ phase: 'asked' });
    leave().stay?.();
    expect(mocks.leaveLoop).not.toHaveBeenCalled();
    expect(useProjectStore.getState().loopLeaving).toBeUndefined();
  });

  it('stays while the tries come back from under the calibration', () => {
    mocks.songAside = true;
    const { go, stay } = leave();
    expect(stay).toBeDefined();
    stay?.();
    expect(go).not.toHaveBeenCalled();
    expect(mocks.leaveLoop).not.toHaveBeenCalled();
  });

  it('closes the calibration first, whose try nobody is asked about', () => {
    mocks.loopTries = [{ id: 'piece' }];
    useProjectStore.getState().setVoiceCalibrationPrompt('settings');
    leave().stay?.();
    expect(mocks.leaveLoop).not.toHaveBeenCalled();
    expect(useProjectStore.getState().voiceCalibrationPrompt).toBeUndefined();
  });
});
