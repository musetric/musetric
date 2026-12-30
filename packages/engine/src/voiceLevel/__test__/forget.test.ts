import { afterEach, expect, it, vi } from 'vitest';
import { voiceLevelStorageKey } from '../store.js';
import { openStand } from './voiceLevel.fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('forgets every microphone, not only the one in use', async () => {
  const stand = openStand();
  const { voiceLevel } = stand.store.get();
  await stand.keepVoice(-40);
  await stand.choose('right');
  await stand.keepVoice(-30);

  stand.voiceLevel.forget();

  expect(stand.store.get().voiceLevel).toMatchObject({
    gainDb: 0,
    set: false,
    missing: true,
  });
  await stand.choose('left');
  expect(stand.store.get().voiceLevel).toEqual(voiceLevel);
  expect(stand.storage.get(voiceLevelStorageKey)).toBe('{}');
});
