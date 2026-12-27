import { pitchReachSteps, pitchStepSeconds } from '@musetric/spectrogram';
import { defaultSampleRate } from '@musetric/utils';
import { type RecordingSegment } from '../player/recordingPieces.cross.js';
import { type SpectrogramTake } from './protocol.cross.js';

export const framesInStep = Math.round(defaultSampleRate * pitchStepSeconds);

const describeTake = (take: SpectrogramTake): string =>
  [
    take.key,
    take.songStartFrame,
    take.tempo,
    take.transpose,
    take.octave,
    take.gainDb,
    take.voiceDb,
  ].join(' ');

export type StepOwners = readonly (string | undefined)[];

export const listStepOwners = (
  segments: readonly RecordingSegment<SpectrogramTake>[],
  stepCount: number,
): StepOwners => {
  const owners = new Array<string | undefined>(stepCount).fill(undefined);
  for (const segment of segments) {
    owners.fill(
      describeTake(segment.piece),
      Math.floor(segment.songStartFrame / framesInStep),
      Math.ceil(segment.songEndFrame / framesInStep),
    );
  }
  return owners;
};

export type StepSpan = {
  from: number;
  to: number;
};

export const findChangedSteps = (
  before: StepOwners,
  after: StepOwners,
): StepSpan[] => {
  const spans: StepSpan[] = [];
  after.forEach((owner, step) => {
    if (owner === before[step]) {
      return;
    }
    const from = Math.max(0, step - pitchReachSteps.ahead);
    const to = Math.min(after.length, step + 1 + pitchReachSteps.back);
    const last = spans.at(-1);
    if (last && from <= last.to) {
      last.to = to;
    } else {
      spans.push({ from, to });
    }
  });
  return spans;
};
