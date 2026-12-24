import { type PitchSpan, toStillCourse } from '@musetric/spectrogram';
import { describe, expect, it } from 'vitest';
import {
  createPitchAxisReader,
  type PitchAxis,
  type PitchMoment,
} from '../axis.cross.js';

const place: PitchAxis = {
  place: {
    center: 60,
    size: 20,
    moves: [{ startsAt: 10, seconds: 2, center: 6, size: 0 }],
  },
  shiftSemitones: 0,
  looped: true,
};

const at = (seconds: number, epochMs: number, playing = true): PitchMoment => ({
  seconds,
  epochMs,
  playing,
});

const getMiddle = (span: PitchSpan): number => (span.low + span.high) / 2;

describe('The axis read by the picture and by the names of the notes', () => {
  it('is the same at a moment of the song however it came there', () => {
    const played = createPitchAxisReader(place);
    for (let frame = 0; frame <= 60; frame += 1) {
      played.read(at(10 + frame / 60, frame * 16));
    }
    const sought = createPitchAxisReader(place);
    expect(played.read(at(11, 1000))).toEqual(sought.read(at(11, 0)));
    expect(getMiddle(sought.read(at(11, 0)))).toBeCloseTo(63);
  });

  it('comes back to the start of a loop in a second', () => {
    const reader = createPitchAxisReader(place);
    reader.read(at(14, 5000));
    expect(getMiddle(reader.read(at(8, 5016)))).toBe(66);
    expect(reader.isGliding(5516)).toBe(true);
    expect(getMiddle(reader.read(at(8.5, 5516)))).toBeCloseTo(63);
    expect(reader.isGliding(6016)).toBe(false);
    expect(getMiddle(reader.read(at(9, 6016)))).toBe(60);
  });

  it('is there at once after a seek without a loop or with the song stopped', () => {
    const straight = createPitchAxisReader({ ...place, looped: false });
    straight.read(at(14, 5000));
    expect(getMiddle(straight.read(at(8, 5016)))).toBe(60);
    const stopped = createPitchAxisReader(place);
    stopped.read(at(14, 5000));
    expect(getMiddle(stopped.read(at(8, 5016, false)))).toBe(60);
  });

  it('is there at once when it was last read long ago', () => {
    const reader = createPitchAxisReader(place);
    reader.read(at(14, 5000));
    expect(getMiddle(reader.read(at(8, 6000)))).toBe(60);
  });

  it('is moved with the notes by their shift', () => {
    const reader = createPitchAxisReader({
      ...place,
      place: toStillCourse({ low: 50, high: 70 }),
      shiftSemitones: -12,
    });
    expect(reader.read(at(0, 0))).toEqual({ low: 38, high: 58 });
    expect(reader.readStored(at(0, 0))).toEqual({ low: 50, high: 70 });
  });
});
