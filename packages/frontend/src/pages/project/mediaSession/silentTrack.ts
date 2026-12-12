import { encodeMonoWav, isWebKit } from '@musetric/engine';
import { createSilentFlacUrl } from './silentFlac.js';

const wavSampleRate = 8000;

const createSilentWavUrl = (durationMs: number): string => {
  const frameCount = Math.ceil((durationMs / 1000) * wavSampleRate);
  const wav = encodeMonoWav(new Float32Array(frameCount), wavSampleRate);
  return URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
};

export const createSilentTrackUrl = (durationMs: number): string =>
  isWebKit() ? createSilentFlacUrl(durationMs) : createSilentWavUrl(durationMs);
