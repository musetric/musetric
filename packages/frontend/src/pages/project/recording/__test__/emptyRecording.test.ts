import { describe, expect, it } from 'vitest';
import { getShownEmptyRecording } from '../emptyRecording.js';

const recording = {
  id: 2,
  name: 'Recording 2',
  active: true,
  empty: true,
  lost: false,
  unsaved: [],
};
const idle = {
  playing: false,
  recording: false,
  busy: false,
  buffering: false,
};
const state = {
  recordings: [recording],
  transport: idle,
};

describe('the words of an empty recording', () => {
  it('are shown while its place is empty', () => {
    expect(getShownEmptyRecording(state)).toBe(recording);
  });

  it.each([
    ['a try is chosen', { loopSelectedTryId: 'first' }],
    [
      'a take is written',
      { transport: { ...idle, playing: true, recording: true } },
    ],
    ['it has a take', { recordings: [{ ...recording, empty: false }] }],
  ])('are not shown when %s', (_name, change) => {
    expect(getShownEmptyRecording({ ...state, ...change })).toBeUndefined();
  });
});
