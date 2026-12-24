import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useProjectStore } from '../../store.js';
import { guardTries } from '../guardTries.js';

const mocks = vi.hoisted(() => ({
  loopTries: new Array<{ id: string }>(),
  guardLeaving: vi.fn<(guard: (go: () => void) => boolean) => void>(),
  leaveLoop: vi.fn(async () => Promise.resolve()),
}));

vi.mock('@musetric/spa-router', () => ({ guardLeaving: mocks.guardLeaving }));
vi.mock('../loopActions.js', () => ({ leaveLoop: mocks.leaveLoop }));
vi.mock('../../../../engine/engine.js', () => ({
  engine: { store: { get: () => ({ loopTries: mocks.loopTries }) } },
}));

const leave = () => {
  const go = vi.fn();
  guardTries();
  return { go, held: mocks.guardLeaving.mock.lastCall?.[0](go) };
};

describe('leaving a song', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loopTries = [];
    useProjectStore.getState().setVoiceCalibrationPrompt(undefined);
  });

  it('goes on where no try waits', () => {
    expect(leave().held).toBe(false);
    expect(mocks.leaveLoop).not.toHaveBeenCalled();
  });

  it('asks what stays of the tries', () => {
    mocks.loopTries = [{ id: 'sung' }];
    const { go, held } = leave();
    expect(held).toBe(true);
    expect(mocks.leaveLoop).toHaveBeenCalledWith({ kind: 'away', go });
  });

  it('closes the calibration first, whose try nobody is asked about', () => {
    mocks.loopTries = [{ id: 'piece' }];
    useProjectStore.getState().setVoiceCalibrationPrompt('settings');
    expect(leave().held).toBe(true);
    expect(mocks.leaveLoop).not.toHaveBeenCalled();
    expect(useProjectStore.getState().voiceCalibrationPrompt).toBeUndefined();
  });
});
