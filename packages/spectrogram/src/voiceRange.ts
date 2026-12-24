import {
  normalizeSpectrogramMaxFrequency,
  normalizeSpectrogramMinFrequency,
} from './common/frequencyRange.js';
import { type SpectrogramVisualConfig } from './config.cross.js';
import { defaultSpectrogramConfig } from './defaultConfig.cross.js';

const spectrumMarginSemitones = 3;
const visibleIntensity = 0.3;
const tiltAnchorFrequency = 440;

export const semitoneOf = (frequency: number): number =>
  12 * Math.log2(frequency / 440) + 69;

export const frequencyOf = (semitone: number): number =>
  440 * 2 ** ((semitone - 69) / 12);

export type VoicePitchRange = {
  minFrequency: number;
  maxFrequency: number;
};

export type VoiceSpectrumBand = {
  minFrequency: number;
  maxFrequency: number;
  levelDb: number;
};

export type VoiceRange = {
  pitch?: VoicePitchRange;
  bands: VoiceSpectrumBand[];
};

export type VoiceSpectrumRangeArg = {
  voiceRange: VoiceRange;
  gainDb: number;
  minDecibel: number;
  visual: SpectrogramVisualConfig;
};

const displayedIntensity = (
  band: VoiceSpectrumBand,
  arg: VoiceSpectrumRangeArg,
): number => {
  const { visual } = arg;
  const center = Math.sqrt(band.minFrequency * band.maxFrequency);
  const tilt = Math.min(
    Math.max(
      (center / tiltAnchorFrequency) ** visual.frequencyTiltSlope,
      visual.frequencyTiltMinGain,
    ),
    visual.frequencyTiltMaxGain,
  );
  const decibel = Math.max(
    1 + (band.levelDb + arg.gainDb) / -arg.minDecibel,
    0,
  );
  const intensity = Math.min(decibel * tilt, 1);
  return intensity ** Math.max(visual.displayGamma, 0.001);
};

const spectrumTopOf = (arg: VoiceSpectrumRangeArg): number => {
  let top = defaultSpectrogramConfig.maxFrequency;
  for (const band of arg.voiceRange.bands) {
    if (band.maxFrequency <= top) {
      continue;
    }
    if (displayedIntensity(band, arg) < visibleIntensity) {
      break;
    }
    top = band.maxFrequency;
  }
  return top;
};

export type VoiceSpectrumRange = {
  minFrequency: number;
  maxFrequency: number;
};

export const voiceSpectrumRange = (
  arg: VoiceSpectrumRangeArg,
): VoiceSpectrumRange | undefined => {
  const { pitch } = arg.voiceRange;
  if (!pitch) {
    return undefined;
  }
  const top = spectrumTopOf(arg);
  const bottom = frequencyOf(
    semitoneOf(pitch.minFrequency) - spectrumMarginSemitones,
  );
  const minFrequency = normalizeSpectrogramMinFrequency(bottom, top);
  return {
    minFrequency,
    maxFrequency: normalizeSpectrogramMaxFrequency(top, minFrequency),
  };
};
