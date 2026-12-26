import { voiceStepFrames } from './voiceWave.cross.js';

export type VoicePlace = {
  songStartFrame: number;
  tempo: number;
};

export const toVoiceStep = (place: VoicePlace, frame: number): number =>
  Math.floor((place.songStartFrame + frame * place.tempo) / voiceStepFrames);

export const toVoiceFrame = (place: VoicePlace, step: number): number =>
  Math.max(
    0,
    Math.ceil((step * voiceStepFrames - place.songStartFrame) / place.tempo),
  );

type HearStep = (step: number, low: number, high: number) => void;

export const hearVoiceSteps = (
  place: VoicePlace,
  fromFrame: number,
  samples: Float32Array,
  hear: HearStep,
): void => {
  let step = toVoiceStep(place, fromFrame);
  let index = 0;
  while (index < samples.length) {
    const end = Math.min(
      samples.length,
      toVoiceFrame(place, step + 1) - fromFrame,
    );
    let low = samples[index];
    let high = low;
    for (; index < end; index += 1) {
      low = Math.min(low, samples[index]);
      high = Math.max(high, samples[index]);
    }
    hear(step, low, high);
    step += 1;
  }
};
