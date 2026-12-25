import { assertDefined } from '@musetric/utils';
import { describe, expect, it } from 'vitest';
import { createRecordingSource } from '../recordingSource.worker.js';

const songLength = 48_000;

const sungIn = (octave: number, songStartFrame = 0) => ({
  takes: [
    {
      key: 'live',
      takeId: 'live',
      songStartFrame,
      tempo: 1,
      transpose: 2,
      octave,
      gainDb: 0,
      frameCount: songLength,
      pageStarts: [0],
    },
  ],
  live: 'live',
});

const openSung = () => {
  const recording = createRecordingSource();
  recording.setTakes(sungIn(0));
  recording.prepare(undefined, 0);
  const source = assertDefined(recording.get(songLength), 'No take is drawn');
  return { recording, source };
};

describe('the octave of a drawn take', () => {
  it('glides to a new one and is read whole at once', () => {
    const { recording, source } = openSung();
    recording.setTakes(sungIn(-1));

    const shown = [1000, 1300, 1600].map((epochMs) => {
      recording.prepare(undefined, epochMs);
      return {
        shown: source.shownTransposeAt(0),
        read: source.transposeAt(0),
        gliding: recording.isGliding(),
      };
    });

    expect(recording.get(songLength)).toBe(source);
    expect(shown).toEqual([
      { shown: 2, read: -10, gliding: true },
      { shown: expect.closeTo(-4), read: -10, gliding: true },
      { shown: -10, read: -10, gliding: false },
    ]);
  });

  it('turns back from where it stands', () => {
    const { recording, source } = openSung();
    recording.setTakes(sungIn(-1));
    recording.prepare(undefined, 1000);
    recording.prepare(undefined, 1300);
    recording.setTakes(sungIn(0));
    recording.prepare(undefined, 1300);
    expect(source.shownTransposeAt(0)).toBeCloseTo(-4);
    recording.prepare(undefined, 1900);
    expect(source.shownTransposeAt(0)).toBe(2);
  });

  it('tells each step of the glide apart and nothing after it', () => {
    const { recording, source } = openSung();
    recording.setTakes(sungIn(-1));
    const stamps = [1000, 1300, 1600, 1700, 1800].map((epochMs) => {
      recording.prepare(undefined, epochMs);
      return source.readShownStamp();
    });
    expect(new Set(stamps).size).toBe(3);
  });

  it('is another recording when the take moved too', () => {
    const { recording, source } = openSung();
    recording.setTakes(sungIn(-1, 480));
    recording.prepare(undefined, 1000);
    expect(recording.get(songLength)).not.toBe(source);
  });
});
