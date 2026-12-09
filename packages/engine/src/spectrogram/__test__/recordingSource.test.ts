import { describe, expect, it } from 'vitest';
import { type SpectrogramTake } from '../protocol.cross.js';
import { createRecordingSource } from '../recordingSource.worker.js';

const chunkFrames = 128;

const take: SpectrogramTake = {
  key: 'live',
  songStartFrame: 0,
  tempo: 1,
  transpose: 0,
  octave: 0,
  frameCount: 48_000,
  pageStarts: [0],
};

const openLiveTake = () => {
  const source = createRecordingSource();
  source.setTakes({ takes: [take], live: take.key });
  return source;
};

type Heard = {
  held?: boolean;
  revision?: number;
};

const sing = (songFrame: number, heard: Heard = {}) => ({
  songFrame,
  revision: heard.revision ?? 1,
  held: heard.held ?? false,
  samples: new Float32Array(chunkFrames).fill(0.5),
});

describe('the live preview of a take', () => {
  it('draws the voice where the song plays', () => {
    const source = openLiveTake();
    expect(source.previewLiveTake(sing(0))?.frameIndex).toBe(0);
    expect(source.previewLiveTake(sing(chunkFrames))?.frameIndex).toBe(
      chunkFrames,
    );
  });

  it('draws on where the song frame wavers within a take', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const wavered = 3 * chunkFrames;
    expect(source.previewLiveTake(sing(wavered))?.frameIndex).toBe(wavered);
  });

  it('draws nothing while a press holds the song', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const pressed = chunkFrames;
    for (let chunk = 0; chunk < 4; chunk += 1) {
      expect(
        source.previewLiveTake(sing(pressed, { held: true })),
      ).toBeUndefined();
    }
    expect(source.liveEnd()).toBe(pressed);
  });

  it('draws nothing past the press until the take covers it', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const pressed = chunkFrames;
    source.previewLiveTake(sing(pressed, { held: true }));
    expect(source.previewLiveTake(sing(pressed))).toBeUndefined();
    expect(source.previewLiveTake(sing(pressed + chunkFrames))).toBeUndefined();
    source.writeLiveTake(0, new Float32Array(pressed + chunkFrames));
    const later = pressed + 3 * chunkFrames;
    expect(source.previewLiveTake(sing(later))?.frameIndex).toBe(later);
  });

  it('draws nothing past a seek until the take covers it', () => {
    const source = openLiveTake();
    source.previewLiveTake(sing(0));
    const sought = 4_800;
    expect(
      source.previewLiveTake(sing(sought, { revision: 2 })),
    ).toBeUndefined();
    source.writeLiveTake(0, new Float32Array(chunkFrames));
    const later = sought + chunkFrames;
    expect(
      source.previewLiveTake(sing(later, { revision: 2 }))?.frameIndex,
    ).toBe(later);
  });
});
