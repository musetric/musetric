import { type TryWave } from './protocol.cross.js';
import {
  hearVoiceSteps,
  toVoiceFrame,
  toVoiceStep,
} from './voiceSteps.worker.js';
import { voiceStepFrames } from './voiceWave.cross.js';

export type TrySamples = {
  takeId: string;
  startFrame: number;
  movedFrames: number;
  tempo: number;
  samples: Float32Array;
  gainDb: number;
};

export const measureTryWave = (
  sung: TrySamples,
  fromFrame: number,
  toFrame: number,
): TryWave => {
  const { startFrame, movedFrames, tempo } = sung;
  const gain = 10 ** (sung.gainDb / 20);
  const place = { songStartFrame: startFrame + movedFrames, tempo };
  const startStep = toVoiceStep(place, 0);
  const firstStep = toVoiceStep(place, fromFrame);
  const firstFrame = toVoiceFrame(place, firstStep);
  const samples = sung.samples.subarray(firstFrame, toFrame);
  const peaks: number[] = [];
  hearVoiceSteps(place, firstFrame, samples, (_step, low, high) => {
    peaks.push(low * gain, high * gain);
  });
  return {
    tryId: sung.takeId,
    startFrame: startStep * voiceStepFrames,
    pointFrameCount: voiceStepFrames,
    firstPoint: firstStep - startStep,
    peaks: Float32Array.from(peaks),
  };
};
