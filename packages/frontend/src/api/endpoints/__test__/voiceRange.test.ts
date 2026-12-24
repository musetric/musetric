import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryClient } from '../../queryClient.js';
import { get } from '../voiceRange.js';

const withoutLine = {
  pitch: { minFrequency: 110, maxFrequency: 440 },
  bands: [{ minFrequency: 100, maxFrequency: 112, levelDb: -30 }],
};

afterEach(() => {
  queryClient.clear();
  vi.restoreAllMocks();
});

describe('the voice range of a song', () => {
  it('comes with the pitch line of the lead', async () => {
    const voiceRange = { line: [0, 6900, 0], ...withoutLine };
    vi.spyOn(axios, 'request').mockResolvedValue({ data: voiceRange });

    await expect(queryClient.query(get(1))).resolves.toEqual(voiceRange);
  });

  it('is refused at once when it was kept without the line', async () => {
    const request = vi
      .spyOn(axios, 'request')
      .mockResolvedValue({ data: withoutLine });

    await expect(queryClient.query(get(1))).rejects.toThrow('line');
    expect(request).toHaveBeenCalledOnce();
  });
});
