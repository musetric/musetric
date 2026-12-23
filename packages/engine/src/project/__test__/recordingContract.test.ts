import { api } from '@musetric/api';
import { expect, it } from 'vitest';

it('validates the recording list with the state of each recording', () => {
  const recording = {
    id: 2,
    name: 'Take',
    active: true,
    empty: false,
    lost: false,
    unsaved: [],
  };

  expect(api.recording.listSchema.parse({ recordings: [recording] })).toEqual({
    recordings: [recording],
  });
  expect(
    api.recording.listSchema.safeParse({
      recordings: [{ ...recording, active: 'true' }],
    }).success,
  ).toBe(false);
});
