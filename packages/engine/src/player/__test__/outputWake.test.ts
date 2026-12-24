import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createSeam, flush } from './seam.fixtures.js';

const open = async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  return seam;
};

const hushErrors = () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  onTestFinished(() => {
    errors.mockRestore();
  });
  return errors;
};

describe('the output woken ahead of a Play', () => {
  it('says nothing when it does not wake', async () => {
    const seam = await open();
    const errors = hushErrors();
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

it('tells nothing of an output that does not wake for a take already stopped', async () => {
  const seam = await open();
  hushErrors();
  const waking = Promise.withResolvers<void>();
  vi.spyOn(seam.outputClock, 'wake').mockReturnValueOnce(waking.promise);
  void seam.player.record(1);
  await flush();
  await seam.player.stop();
  waking.reject(new Error('The output did not resume in 5000 ms'));
  await flush();
  expect(seam.store.get().outputClosed).toBe(false);
  expect(seam.store.get().session).toBe('idle');
});
