import { afterEach, expect, it, vi } from 'vitest';
import { voiceLevelStorageKey } from '../store.js';
import { openStand } from './voiceLevel.fixtures.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('forgets the microphone in use and no other', async () => {
  const stand = openStand();
  const { voiceLevel } = stand.store.get();
  await stand.keepVoice(-40);
  stand.choose('right');
  await stand.keepVoice(-30);

  stand.voiceLevel.forget();

  expect(stand.store.get().voiceLevel).toMatchObject({
    gainDb: 0,
    set: false,
    missing: true,
  });
  stand.choose('left');
  expect(stand.store.get().voiceLevel.gainDb).toBe(23.5);
  stand.voiceLevel.forget();
  expect(stand.store.get().voiceLevel).toEqual(voiceLevel);
  expect(stand.storage.get(voiceLevelStorageKey)).toBe('{}');
});
