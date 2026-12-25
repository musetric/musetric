import { expect, it, onTestFinished, vi } from 'vitest';
import { createSeam, flush } from './seam.fixtures.js';

it('plays after Stop and Play are queued while the first Play starts', async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  const first = seam.player.play();
  expect(seam.store.get().session).toBe('starting');
  const stopping = seam.player.stop();
  const last = seam.player.play();
  await Promise.all([first, stopping, last]);
  expect(seam.store.get().session).toBe('playing');
});

it('does not send a second Play when no Stop was queued', async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  const first = seam.player.play();
  const second = seam.player.play();
  await Promise.all([first, second]);
  expect(seam.store.get().session).toBe('playing');
  expect(seam.toWorklet.filter((command) => command === 'play')).toHaveLength(
    1,
  );
});

it('sends no Play that a Stop overtakes while the output wakes', async () => {
  const seam = await createSeam();
  onTestFinished(() => {
    seam.close();
  });
  const waking = Promise.withResolvers<void>();
  vi.spyOn(seam.outputClock, 'wake').mockReturnValueOnce(waking.promise);
  const started = seam.player.play();
  const stopped = seam.player.stop();
  await flush();
  waking.resolve();
  await Promise.all([started, stopped]);
  expect(seam.toWorklet).not.toContain('play');
});
