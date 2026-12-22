import { expect, it, vi } from 'vitest';
import { type MeasureDevice } from './device.js';
import { type LinkEnds } from './link.js';
import { openMeasurePage } from './page.js';

const { close } = vi.hoisted(() => ({ close: vi.fn() }));

vi.mock('./device.js', () => ({
  deviceLinks: {
    android: async (_device: MeasureDevice, ends: LinkEnds) => {
      await Promise.resolve();
      return {
        send: async () => {
          await Promise.resolve();
          ends.deliver('broken JSON PRIVATE-PCM-MARKER');
        },
        sendInput: vi.fn().mockResolvedValue(undefined),
        close,
      };
    },
  },
}));

it('does not put malformed page data into the transport error', async () => {
  await expect(
    openMeasurePage({ kind: 'android', port: 1234 }),
  ).rejects.toThrow(/^The page sent an invalid message$/);
  expect(close).toHaveBeenCalledOnce();
});
