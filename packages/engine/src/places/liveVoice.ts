import { pitchStepSeconds } from '@musetric/spectrogram';
import { defaultSampleRate } from '@musetric/utils';
import { type SungPitch } from '../pitchAxis/axis.cross.js';
import { type EngineRange } from '../protocol.cross.js';
import {
  breathSeconds,
  listVoiceStretches,
  type VoiceStretch,
} from './closeness.cross.js';
import { type StepSpan } from './pitch.es.js';

const centsInSemitone = 100;
const stepsInSecond = Math.round(1 / pitchStepSeconds);
const breathSteps = Math.round(breathSeconds * stepsInSecond);

const findPauseEnd = (recording: Float32Array, span: StepSpan): number => {
  let pauseEnd = span.from;
  let silentSteps = 0;
  for (let { from: step } = span; step < span.to; step += 1) {
    silentSteps = recording[step] ? 0 : silentSteps + 1;
    if (silentSteps >= breathSteps) {
      pauseEnd = step + 1;
    }
  }
  return pauseEnd;
};

export type LiveVoice = {
  begin: (range: EngineRange) => void;
  hear: (sung: SungPitch) => VoiceStretch[];
};

export const createLiveVoice = (lead: Float32Array): LiveVoice => {
  let recording = new Float32Array(lead.length);
  let left: StepSpan = { from: 0, to: 0 };
  let heardTo = 0;
  let settled: VoiceStretch[] = [];

  const toStep = (seconds: number) =>
    Math.min(lead.length, Math.round(seconds * stepsInSecond));

  const judge = (from: number, to: number): VoiceStretch[] =>
    listVoiceStretches(
      { stepSeconds: pitchStepSeconds, lead, recording },
      { from, to },
      [],
    );

  return {
    begin: (range) => {
      recording = new Float32Array(lead.length);
      left = {
        from: toStep(range.fromFrame / defaultSampleRate),
        to: toStep(range.toFrame / defaultSampleRate),
      };
      heardTo = left.from;
      settled = [];
    },
    hear: (sung) => {
      const { startSeconds, stepSeconds, semitones } = sung;
      semitones.forEach((semitone, index) => {
        const step = toStep(startSeconds + index * stepSeconds);
        recording[step] = centsInSemitone * semitone;
      });
      const to = toStep(startSeconds + semitones.length * stepSeconds);
      heardTo = Math.max(heardTo, Math.min(to, left.to));
      const pauseEnd = findPauseEnd(recording, { ...left, to: heardTo });
      if (pauseEnd > left.from) {
        settled = [...settled, ...judge(left.from, pauseEnd)];
        left = { ...left, from: pauseEnd };
      }
      return [...settled, ...judge(left.from, heardTo)];
    },
  };
};
