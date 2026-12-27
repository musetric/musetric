import { defaultSampleRate } from '@musetric/utils';
import { type SpectrogramSourceInput } from './common/source.js';
import { createPitchSettings } from './fundamentalFrequency/settings.es.js';

const concertCents = 6900;
const concertFrequency = 440;
const octaveCents = 1200;

export const pitchStepSeconds = 0.01;

const settings = createPitchSettings(defaultSampleRate);
const stepSamples = pitchStepSeconds * defaultSampleRate;
const toReachSteps = (frames: number): number =>
  Math.ceil((frames * settings.hop + settings.support) / stepSamples);

export const pitchReachSteps = {
  back: toReachSteps(settings.reachBackFrames),
  ahead: toReachSteps(settings.reachAheadFrames),
};

export const getPitchHop = (sampleRate: number): number =>
  createPitchSettings(sampleRate).hop;

export const toPitchCents = (frequency: number): number =>
  frequency > 0
    ? concertCents + octaveCents * Math.log2(frequency / concertFrequency)
    : 0;

export type PitchTrack = {
  hopSeconds: number;
  firstFrame: number;
  values: Float32Array;
  confidence: Float32Array;
};

export type PitchFrames = {
  firstFrame: number;
  frameCount: number;
  voiceDb?: number;
};

export type PitchTracker = {
  track: (
    source: SpectrogramSourceInput,
    frames: PitchFrames,
  ) => Promise<PitchTrack>;
  dispose: () => void;
};

export const toPitchLine = (track: PitchTrack): Float32Array<ArrayBuffer> => {
  const framesInStep = Math.round(pitchStepSeconds / track.hopSeconds);
  return Float32Array.from(
    { length: Math.ceil(track.values.length / framesInStep) },
    (_, step) => toPitchCents(track.values[step * framesInStep]),
  );
};
