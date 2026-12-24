import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createSeam } from './seam.fixtures.js';

const open = async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  return seam;
};

describe('the output woken ahead of a Play', () => {
  it('says nothing when it does not wake', async () => {
    const seam = await open();
    const errors = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    onTestFinished(() => {
      errors.mockRestore();
    });
    seam.failWake(new Error('The output did not resume in 5000 ms'));
    await seam.player.wakeOutput();
    expect(errors).toHaveBeenCalledOnce();
    expect(seam.store.get().outputClosed).toBe(false);
    expect(seam.store.get().session).toBe('idle');
  });

  it('is asked at once, and never under a playing song', async () => {
    const seam = await open();
    const wake = vi.spyOn(seam.outputClock, 'wake');
    void seam.player.wakeOutput();
    expect(wake).toHaveBeenCalledOnce();
    await seam.player.play();
    wake.mockClear();
    await seam.player.wakeOutput();
    expect(wake).not.toHaveBeenCalled();
  });
});
