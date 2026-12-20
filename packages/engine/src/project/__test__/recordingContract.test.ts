import { api } from '@musetric/api';
import { expect, it } from 'vitest';

it('validates the recording list with its playback and history state', () => {
  const recording = {
    id: 2,
    name: 'Take',
    active: true,
    canUndo: true,
    canRedo: false,
    empty: false,
    lost: false,
    unsaved: [],
  };

  expect(api.recording.listSchema.parse({ recordings: [recording] })).toEqual({
    recordings: [recording],
  });
  expect(
    api.recording.listSchema.safeParse({
      recordings: [{ ...recording, canUndo: 'true' }],
    }).success,
  ).toBe(false);
});
